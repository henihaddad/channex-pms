# 02 — Personas & Role-Based Access Control

**Status:** `accepted` (2026-09-02) — `packages/authz` is generated from §2.3 and §2.4; the matrix test fails on drift. Sensitive permissions reach a role only through a `!` cell.
and operations roles added).

Access control is the feature most closed channel managers get wrong: they ship two
roles ("admin" and "not admin"), so the cleaner can wipe a rate plan and the owner
cannot see a single statement. For a manager operating other people's assets, this
is not a convenience — it is the basis of the commercial relationship. We treat
authorisation as a core domain.

## 2.1 Model in one line

> A **grant** binds a **subject** to a **role** within a **scope**, optionally
> narrowed by **overrides**.

```
grant = (subject, role, scope, overrides?, expires_at?)
```

- **Subject** — a user, a service account, or an unaccepted invitation.
- **Role** — a named, versioned bundle of permissions (system or custom).
- **Scope** — `organization` | `group` | `property`. Permissions cascade downward.
- **Overrides** — explicit `allow` / `deny` on individual permissions. `deny` wins
  at any level.
- **`expires_at`** — optional. Contractors, seasonal cleaners and support access
  should expire on their own.

Everything is **deny by default**. No grant means no data; an unknown permission
string evaluates to deny.

### Scope resolution

```mermaid
flowchart TD
  O[Organization: Coastal Stays] --> G1[Group: Lisbon]
  O --> G2[Group: Algarve]
  O --> G3[Group kind=owner: Silva family]
  G1 --> P1[Property: Alfama 2B]
  G1 --> P2[Property: Chiado Loft]
  G2 --> P3[Property: Lagos Villa]
  G3 --> P1
  G3 --> P3
```

A grant on `G1` covers `P1` and `P2`. A property can belong to several groups — a
city cluster *and* an owner group — so a subject's effective permissions are the
**union of allows minus the union of denies** across every path that reaches it.
This is exactly how an STR portfolio is organised in practice, and it is why scope
had to be a graph rather than a tree.

> **Channex parity.** Channex property users are `owner` or `user` plus a JSON
> access-policy override, and groups bundle properties. Our model is a strict
> superset. When provisioning Channex-side users (only needed if a human logs into
> Channex directly), `org_owner` and `property_manager` map to `owner`, everything
> else to `user` plus overrides. Our own roles are enforced in *our* application —
> we never rely on Channex for authorisation.

## 2.2 Personas and system roles

| Role key | Persona | Default scope | What their day looks like |
|---|---|---|---|
| `platform_operator` | SaaS operator / self-host sysadmin | **outside** tenancy | Provisions tenants, watches queues and connector health, handles escalations. Cannot read guest PII or messages without a consented, audited impersonation session. |
| `org_owner` | Founder of the management company | organization | Full control: billing, tenancy, connectivity credentials, owner agreements, destructive actions. At least one per org, always. |
| `org_admin` | Head of ops | organization | Everything except billing, ownership transfer and org deletion. |
| `portfolio_manager` | City / cluster manager | group | Compares listings, sets pricing strategy for the cluster, manages staff and owners within it. The most common senior role at STR scale. |
| `property_manager` | Manager of specific listings | property | Owns a set of listings end to end: content, channels, rates, operations, the owner relationship. |
| `revenue_manager` | Revenue / distribution | group or property | Lives in the portfolio calendar and rate grid. Bulk edits, yield rules, restrictions, pace. Does **not** manage staff, owners or billing. |
| `reservations_agent` | Bookings / guest services | property or group | Bookings, modifications, access credentials, guest messages, front desk where the property is a hotel. Cannot change published rates or channel mappings. |
| `ops_coordinator` | Turnover / cleaning coordinator | group | **The STR operational hub.** Builds the daily turnover schedule, assigns crews, triages maintenance, chases same-day changeovers. |
| `cleaner` | Cleaner or cleaning company | property or group | Their own assigned tasks, checklists, photos, unit status. Mobile-only. No rates, no guest financials, no messaging, no other cleaners' work. |
| `maintenance_tech` | Handyman / contractor | property or group | Assigned maintenance issues, photos, costs, unit status. Often an external contractor — hence expiring grants and a narrow surface. |
| `guest_relations` | Guest comms / reviews | property or group | The unified inbox, templates, reviews. Booking context, not payment data. |
| `finance` | Bookkeeper / accountant | organization or group | Folios, invoices, owner statements, payouts, commission and tax reports, exports. Read-only on operations. |
| `owner` | **Property owner (external)** | property (their own) | Their own listings only: calendar, bookings (limited guest detail), statements, payouts, expenses, and blocking dates for their own stays. Never sees other owners' anything. |
| `viewer` | Investor, asset manager, analyst | any | Read-only dashboards and reports. No guest PII by default. |
| `service_account` | Integration / script, or the host's AI assistant | organization | API-key or OAuth identity. Permissions always explicitly enumerated — no role defaults. |

**Where each role lands.** Signing in opens the page a person's work is on (`server/home.ts`):
Today for everybody whose role reads reports, the owner portal for an owner, the day on the phone
(`/cleaner`, [08 §8.7](./08-operations-and-turnover.md#87-the-phone-page-of-cleaners-and-technicians)) for cleaners and
technicians. The menu, the search, the keyboard shortcuts and the phone's bar offer only what opens
for the person looking: `PAGE_NEEDS` in `(console)/nav.ts` names the permission of every page, a
section leads to its first page that opens, and a section without one is not shown. A unit test pins
which pages are closed to which role, so a changed cell in §2.4 is seen as a changed menu. The page
that says "no access" names who to ask and leads back to the person's own page.

**The team page** (Settings → Team & roles, for `org_owner` and `org_admin`) lists who can sign in,
says in words what each role can do, and changes a role in place after a question that repeats those
words. Nobody changes their own role. Property owners are invited from the owners' page together with
their places and are not listed with the team. Whoever loses access leaves nothing behind: their open
cleans, repairs and conversations go back to nobody, where the boards show them as open, and they
leave their crews. Somebody who works with a link of their own (RBAC-13) stands there too, "without an
account" where others have an address, and can be given the two roles a link opens and no other.

**Persona without a role of its own: the host who runs the business through Claude.** An
independent host or a small manager (one to twenty listings, often the `org_owner` themselves)
who would rather say "raise the weekends in December by 15 %", "who arrives tomorrow?", "answer
the parking question" to Claude (claude.ai, Claude Desktop, Claude Code) than open five
channel extranets. Claude cannot reach Airbnb or Booking.com on its own; we are that
connection. On claude.ai the person pastes our MCP server's address as a custom connector,
signs in to OTAbridge and approves Claude at one of four access levels (§2.8): "Sign in with
OTAbridge" ([04 §4.7b](./04-architecture.md#47b-mcp-server-for-ai-assistants)), no key to
copy. For Claude Code, Claude Desktop or a script they create an API key on Settings → API &
AI instead. Either way Claude acts as a **service account**: every tool call is a
permission-checked, audited request like any other, attributed "via Claude (claude.ai)" for a
connected app or "via API key ‘Claude’" for a key, and to the person who approved or created
it. Approving needs the same right as creating a key (`api_key:create`), and the access is
never more than the approving person holds. Features built for this persona: API keys, the
operations API ([04 §4.7a](./04-architecture.md#47a-api-keys-and-the-operations-api)), the MCP
server and its sign-in.

**Not a role: the guest.** Guests exist in a separate identity space with no
staff-console access ([10](./10-booking-engine.md)): magic-link authentication to a
booking-scoped portal, able to see only their own reservation.

### Why `owner` is a first-class role, not a report

An STR manager's client is the owner. Owners currently receive a monthly PDF and
call to ask why March was lower than February. Giving them a real, permission-scoped
login — their calendar, their bookings, their statement with every line traceable —
removes a whole category of support work and is the clearest reason for a manager to
switch. It also means owner data isolation must be provably correct, since owners are
frequently each other's competitors.

## 2.3 Permission catalogue

Permissions are `resource:action`. Actions: `read`, `create`, `update`, `delete`,
`execute`.

| Domain | Permissions |
|---|---|
| Organization | `org:read`, `org:update`, `org:delete`, `org:transfer_ownership` |
| Group | `group:read|create|update|delete` |
| Property | `property:read|create|update|delete`, `property:publish_content`, `property:clone`, `property:bulk_import` |
| People | `member:read`, `member:invite`, `member:update_role`, `member:remove`, `role:manage_custom` |
| Inventory | `room_type:read|create|update|delete`, `rate_plan:read|create|update|delete`, `unit:read|create|update|delete` |
| ARI | `ari:read`, `ari:update_availability`, `ari:update_rate`, `ari:update_restriction`, `ari:bulk_execute`, `ari:force_resync` |
| Yielding | `yield_rule:read|create|update|delete`, `yield_rule:execute` |
| Channels | `channel:read`, `channel:create`, `channel:update_settings`, `channel:update_mapping`, `channel:activate`, `channel:deactivate`, `channel:delete`, `channel:read_credentials`, `channel_account:manage` |
| Reservations | `booking:read`, `booking:read_pii`, `booking:read_payment_instrument`, `booking:create`, `booking:modify`, `booking:cancel`, `booking:assign_unit`, `booking:check_in_out`, `booking:resolve_unmapped`, `guest:erase` |
| Access | `access_credential:read`, `access_credential:issue`, `access_credential:revoke` |
| Operations | `turnover:read`, `turnover:read_own`, `turnover:update`, `turnover:assign`, `turnover:complete`, `unit:update_status`, `maintenance:read`, `maintenance:create`, `maintenance:update`, `maintenance:assign`, `block:manage`, `checklist:manage`, `note:create` |
| Finance | `folio:read|update`, `charge:create`, `payment:capture`, `payment:refund`, `invoice:issue`, `tax:manage` |
| Owners | `owner:read`, `owner:create`, `owner:update`, `agreement:read`, `agreement:manage`, `statement:read`, `statement:read_own`, `statement:generate`, `statement:approve`, `statement:send`, `expense:read`, `expense:create`, `expense:approve`, `payout:read`, `payout:execute` |
| Messaging | `message:read`, `message:send`, `message:close_thread`, `template:read|manage`, `automation:manage` |
| Reviews | `review:read`, `review:respond` |
| Insight | `report:read`, `report:read_financial`, `report:read_own`, `export:execute`, `audit:read` |
| The person themself | `notification:manage_own` |
| Platform | `api_key:read|create|revoke`, `webhook:manage`, `plugin:read|install|configure`, `billing:read|manage`, `impersonation:execute` |

### Sensitive permissions

Never included in any system role; granted deliberately only:

- `booking:read_payment_instrument` — masked card metadata. Gated, audited per read,
  rate-limited per subject.
- `channel:read_credentials` / `channel_account:manage` — OTA credentials and tokens.
- `payout:execute` — moves real money to owners. Step-up auth, and four-eyes where
  the org enables it.
- `impersonation:execute` — see §2.7.
- `org:delete` / `property:delete` — irreversible, step-up auth. An organization is deleted 30 days
  after it was closed, and kept if its owner says so before
  ([12 §12.3](./12-platform-admin-and-billing.md#123-tenant-lifecycle)).
- `guest:erase` — takes everything about a person out of the records
  ([08 §8.12](./08-operations-and-turnover.md#812-guests), GST-6): irreversible, step-up auth.

### `*_own` permissions

`turnover:read_own`, `statement:read_own` and `report:read_own` are **row-filtered**
variants: the subject sees only rows they are the assignee or the owner of. `notification:manage_own`
covers a person's own notifications, devices and choices, and exists in this form only: nobody may
read what a colleague is told of ([09 §9.11](./09-messaging-and-inbox.md#911-notifications)). They are
enforced in the query, never by post-filtering, and they are what make the `cleaner`
and `owner` roles safe. The same holds for every `⊙` cell of §2.4: a cleaner's `booking:read` is a
right to their own rows, not to the reservation list. `withPermission` therefore refuses such a right
unless the handler says that it filters by the person (`ownRows: true`, RBAC-10); with it, the
handler finds the filter in `ctx.rowFilter` and the person in `ctx.userId`.

## 2.4 Role → permission matrix

`✓` full · `R` read only · `·` none · `!` granted, and asks for the password again (§2.6) for whatever a plain `R` of the row would not give ·
`○` off by default, grantable via override · `⊙` own rows only, and so is what follows a `+` in the same cell · a `✓` cell is a superset of the row's `⊙` permissions (a coordinator can open the cleaner app for their own tasks)

| Domain | `org_owner` | `org_admin` | `portfolio_manager` | `property_manager` | `revenue_manager` | `reservations_agent` | `ops_coordinator` | `cleaner` | `maintenance_tech` | `guest_relations` | `finance` | `owner` | `viewer` |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Organization | ✓ | R+update | R | R | R | · | R | · | · | · | R | · | R |
| Close or hand over the organization | ! | · | · | · | · | · | · | · | · | · | · | · | · |
| Groups | ✓ | ✓ | R+update | R | R | · | R | · | · | · | R | · | R |
| Properties | ✓ | ✓ | ✓ | ✓ | R | R | R | R⊙ | R⊙ | R | R | R⊙ | R |
| Clone / bulk import property | ✓ | ✓ | ✓ | ○ | · | · | · | · | · | · | · | · | · |
| People & roles | ✓ | ✓ | ✓ (group) | ✓ (property) | · | · | ○ crews | · | · | · | · | · | · |
| Custom roles | ✓ | ✓ | · | · | · | · | · | · | · | · | · | · | · |
| Room types / units | ✓ | ✓ | ✓ | ✓ | R | R | R | R⊙ | R⊙ | · | R | R⊙ | R |
| Rate plans | ✓ | ✓ | ✓ | ✓ | ✓ | R | · | · | · | · | R | R⊙ | R |
| ARI (avail/rates/restrictions) | ✓ | ✓ | ✓ | ✓ | ✓ | ○ avail | · | · | · | · | R | R⊙ | R |
| Bulk ARI + force resync | ✓ | ✓ | ✓ | ✓ | ✓ | · | · | · | · | · | · | · | · |
| Yield rules | ✓ | ✓ | ✓ | ✓ | ✓ | · | · | · | · | · | · | · | R |
| Channel settings & mapping | ✓ | ✓ | ✓ | ✓ | R | · | · | · | · | · | · | · | R |
| Channel accounts / credentials | ! | ! | ○ | ○ | · | · | · | · | · | · | · | · | · |
| Bookings (read) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ⊙ today | ⊙ | ✓ | ✓ | R⊙ limited | R aggregate |
| Guest PII | ✓ | ✓ | ✓ | ✓ | ○ | ✓ | ○ name only | · | · | ✓ | ✓ | · | ○ |
| Erase a guest's data | ! | ! | ○ | ○ | · | · | · | · | · | · | · | · | · |
| Payment instrument | ! | ! | ○ | ! | · | ! | · | · | · | · | ! | · | · |
| Create / modify / cancel booking | ✓ | ✓ | ✓ | ✓ | ○ | ✓ | · | · | · | · | · | · | · |
| Assign unit, check in/out | ✓ | ✓ | ✓ | ✓ | · | ✓ | ✓ | · | · | · | · | · | · |
| Access credentials | ✓ | ✓ | ✓ | ✓ | · | ✓ | ✓ | · | · | R | · | · | · |
| Unmapped booking queue | ✓ | ✓ | ✓ | ✓ | ✓ | ○ | · | · | · | · | · | · | · |
| Turnover board | ✓ | ✓ | ✓ | ✓ | · | R | ✓ | ⊙ | · | · | · | R⊙ | R |
| Assign crews / tasks | ✓ | ✓ | ✓ | ✓ | · | · | ✓ | · | · | · | · | · | · |
| Unit status | ✓ | ✓ | ✓ | ✓ | · | ✓ | ✓ | ⊙ | ⊙ | · | · | · | · |
| Maintenance | ✓ | ✓ | ✓ | ✓ | · | create | ✓ | ⊙ + create | ⊙ | · | R | R⊙ + create | R |
| Blocks (incl. owner stays) | ✓ | ✓ | ✓ | ✓ | ○ | ○ | ✓ | · | · | · | · | ⊙ own stays | · |
| Folios & charges | ✓ | ✓ | ✓ | ✓ | · | ✓ | · | · | · | · | ✓ | · | R⊙ |
| Capture / refund payment | ! | ! | ○ | ! | · | ○ | · | · | · | · | ! | · | · |
| Invoices & tax | ✓ | ✓ | R | R | · | R | · | · | · | · | ✓ | R⊙ | R |
| Owners & agreements | ✓ | ✓ | ✓ | R | · | · | · | · | · | · | R | R⊙ own | · |
| Statements: generate/approve/send | ✓ | ✓ | ✓ | ○ | · | · | · | · | · | · | ✓ | · | · |
| Statements: read | ✓ | ✓ | ✓ | ✓ | · | · | · | · | · | · | ✓ | ⊙ | ○ |
| Expenses | ✓ | ✓ | ✓ | ✓ create | · | · | ✓ create | create | create | · | ✓ approve | R⊙ | · |
| Payouts | ! | ! | R | · | · | · | · | · | · | · | ! | R⊙ | · |
| Guest messaging | ✓ | ✓ | ✓ | ✓ | · | ✓ | ○ | · | · | ✓ | · | · | · |
| Templates & automation | ✓ | ✓ | ✓ | ✓ | · | R | ○ | · | · | ✓ | · | · | · |
| Reviews | ✓ | ✓ | ✓ | ✓ | R | R | · | · | · | ✓ | · | R⊙ | R |
| Operational reports | ✓ | ✓ | ✓ | ✓ | ✓ | R | ✓ | · | · | R | ✓ | ⊙ | ✓ |
| Financial reports | ✓ | ✓ | ✓ | ✓ | R | · | · | · | · | · | ✓ | ⊙ | ○ |
| Exports | ✓ | ✓ | ✓ | ✓ | ✓ | ○ | ○ | · | · | ○ | ✓ | ⊙ | ○ |
| Own notifications | ⊙ | ⊙ | ⊙ | ⊙ | ⊙ | ⊙ | ⊙ | ⊙ | ⊙ | ⊙ | ⊙ | · | ⊙ |
| Audit log | ✓ | ✓ | R (group) | R (property) | · | · | · | · | · | · | R | · | · |
| API keys & webhooks | ✓ | ✓ | ○ | ○ | · | · | · | · | · | · | · | · | · |
| Plugins | ✓ | ✓ | ○ | ○ | · | · | · | · | · | · | · | · | · |
| Billing | ✓ | · | · | · | · | · | · | · | · | · | R | · | · |

This table is **normative**: `packages/authz/roles.ts` is generated from it and a
test asserts they agree. Changing a cell means changing the spec.

*Exports* says who may take data out of the console, not what they may read: a file, a printed list
or a report by email needs the permission of what is in it as well
([11 §11.3](./11-dashboards-and-analytics.md#113-report-catalogue), REP-4 and REP-6).

*Access credentials* are door codes ([08 §8.4a](./08-operations-and-turnover.md#84a-how-guests-get-in)).
`ops_coordinator` puts them on doors, and `guest_relations` is the one a guest writes to when the
door stays shut. `cleaner` and `maintenance_tech` have no right to codes: their phone page shows how
to get into the places of their own open work, on the days around it (OPS-17). Saying once how
guests get into a place is `property:update`.

*Assign crews / tasks* includes the people who do it: whoever holds `turnover:assign` for the whole
organization may add somebody who cleans or repairs with a link of their own, send the link, make a
new one and take the person off again (RBAC-13), as far as the role is one they may give (RBAC-11).
Inviting somebody with an account stays with *People & roles*.

## 2.5 Custom roles

`org_owner` / `org_admin` may clone a system role and adjust it. Custom roles:

- are scoped to the owning organization;
- can never include a permission the editing subject does not itself hold (no
  privilege escalation by role authoring);
- are versioned — editing creates a new version, existing grants keep theirs until
  migrated, and the audit log records both;
- cannot be deleted while grants reference them.

**Presets we ship as examples:** *Cleaning Company* (own tasks across a group,
90-day expiry), *Co-host* (one property, bookings + messaging + calendar, no
financials), *OTA Consultant* (channels + ARI + reports, no PII, 90-day expiry),
*Owner with Booking Rights* (owner plus the ability to block and take direct
bookings on their own unit), *Night Auditor* (bookings + financial reports, no rate
access).

## 2.6 Authentication and step-up

- Email + password (Argon2id) plus **TOTP 2FA**; WebAuthn/passkeys planned.
- **OIDC / SAML SSO** with domain auto-provisioning for larger tenants; SSO group
  claims may map to grants.
- Owners and cleaners get **passwordless magic-link login** by default — they log in
  rarely, and a forgotten password is the main reason an owner portal goes unused.
- **A link of somebody's own.** Whoever cleans or repairs needs no address and no password at all: the
  office writes down a name and hands out a link that opens their phone page
  ([08 §8.7a](./08-operations-and-turnover.md#87a-a-link-of-somebodys-own)). What it opens, and what it
  never does, is RBAC-13.
- **Invitations.** One link for one address and one role, good for a week, in the language the
  inviter picks. Sending it again makes a new link and ends the old one; it can be taken back until
  somebody has used it, and one that ran out stays on the list for a month so that it can be sent
  again. The page it opens says who invites, to which team and as what. A new colleague gives a name
  and a password; cleaners and technicians may leave the password empty and sign in by link from then
  on. Somebody who already has an account joins with it: no second password to choose, and their
  second factor is asked as at every sign-in.
- **Several organizations.** One account can belong to any number of them. The account menu, the
  owner portal's header and the "no access" page have one button for each, and the browser opens the
  one it was in last. An organization somebody has left is no longer offered.
- Console users can ask for a **sign-in link** instead of typing the password ("Email
  me a sign-in link"; "Forgot?" opens the link-only form). The answer never says
  whether the address has an account. An owner-portal link lands in the owner
  portal, a console link in the console, and a link that was used or ran out on the
  page that sends another one of its kind.
- **The second factor stands behind every way in.** A password, a console link, an
  owner-portal link and an invitation each lead a user with TOTP enabled to the TOTP
  step, and from there to where they were going (RBAC-12). A TOTP challenge token is
  never accepted as a sign-in link.
- Sign-up asks for the country and currency from ISO lists named in the visitor's
  language (country guessed from the browser's language region, currency following
  it), and derives the URL slug (shown as the "web address") from the organization name,
  editable in place. A refused sign-up or sign-in comes back with one translated message
  per field (a taken web address under that field) and everything typed except the
  password; identity error codes never reach the screen.
- Sessions are short-lived JWT access tokens (≤15 min) with rotating refresh tokens
  bound to a device fingerprint; server-side revocation for "sign out everywhere".
  The refresh token (30 days) keeps a person signed in: an open console tab renews the
  access token every ten minutes and on return to the tab, and a page load whose access
  token has lapsed passes through `GET /api/v1/auth/refresh` and back. A refresh token
  just replaced still works for 60 seconds on the same device, so two tabs (or a page
  and its request) refreshing at once both stay signed in; after that it is dead.
- **Step-up (`!`): the password again, for what cannot be taken back.** Three kinds of thing ask for
  it: what moves money (capture and refund, **executing an owner payout**), what shows a secret (card
  metadata, channel credentials) and what ends something (closing the organization or handing it
  over, deleting a property, erasing what is on file about a guest). They are always audited with
  actor, reason and IP. Looking is not one of them: a `!` cell asks for whatever a plain `R` of its
  row would not give, so finance opens the list of payouts without it. An operation can say so against
  its row, in both directions (`withPermission({ stepUp })`): keeping an account that was closed takes
  nothing away and asks for nothing. A question asked at every turn is one people stop reading.
- **It counts for five minutes,** and so does the password typed to sign in (with the second factor
  where there is one), to sign up, or to accept an invitation with a new account. A sign-in link by
  email does not count: whoever opens the mailbox has not shown that they know the password. Wrong
  ones count toward the same lock of the account as at sign-in, wherever they are typed.
  An install still in development can set `PMS_STEP_UP=off` to skip the password
  re-check (the permission, scope and audit checks still run); the default is on, and it
  must be on before real customers sign in.
- **The password is asked where the work is.** Holding a deposit, charging a card, refunding,
  reading card details, paying an owner, changing the words that tell guests where to pay and closing
  the account ask for it in a dialog over the page and then carry on with what was typed. An action without such a dialog goes
  to `/step-up` and comes back to a page that looks as before, so nothing that moves money or closes
  the account may be one of those (`check:handlers`). Writing down money that came
  another way (cash, a transfer) and asking a guest to pay touch no card: they need `folio:update`
  and no password. Coming back from Airbnb after connecting it is the second half of a trip that the
  password was asked for at its start, however long the host was there.
- **The activity log is for people.** Settings → Activity log says in words who did what to which
  booking, place or person, by day, with a link to it, and which app or key it came through. It can
  be narrowed to one person, to the guests, to the work done by itself, or to one area. What
  somebody only opened is left out until asked for, except door codes and card details, which always
  show. "Check the log" reads the whole chain and says whether every entry is as it was written.
- **Optional four-eyes mode** (per org) for bulk ARI operations above a configurable
  blast radius, and for owner payouts above a configurable amount.
- Enforceable IP allowlists per grant for `service_account` and `platform_operator`.

## 2.7 Impersonation and break-glass

1. `platform_operator` requests impersonation of a tenant with a written reason.
2. An `org_owner` or `org_admin` approves, or the tenant has pre-granted time-boxed
   support access in settings.
3. The session is capped (default 60 min), read-only unless write is explicitly
   approved, and **PII is redacted by default**.
4. A persistent banner shows the tenant's users and the operator that impersonation
   is active. It appears in the tenant's own audit log.
5. Every request is tagged `impersonated_by` and retained for two years.

Break-glass (no tenant available to approve) exists for incident response, is
limited to `org_owner`-level read, emails the tenant immediately, and requires two
operators to authorise.

## 2.8 Service accounts

- Belong to an organization, hold explicitly enumerated permissions, never a role: the
  grant is `(service_account, role service_account, organization, overrides.allow = […])`,
  and the role `service_account` holds nothing on its own, so the permission engine
  evaluates a key exactly like a person and only the enumerated list counts.
- Credentials: API key (`otab_` + at least 32 URL-safe random characters, shown once,
  stored as its SHA-256, the first twelve characters kept visible to tell keys apart) or
  OAuth2 client-credentials for partner integrations (not built yet).
- **One service account per key**, created with the key on Settings → Connect Claude & API
  (`api_key:create`). The host picks an access level, each an explicit permission list
  (core `apiKeyPermissions`), narrowed to what the creating person holds at organization
  scope and for every row (no escalation by authoring, as for custom roles §2.5; a right to one's
  own rows only, RBAC-10, is not given on):

  | Access level | What the key can do |
  |---|---|
  | Full access | Every permission except the list below |
  | Read only | Every `:read`, `:read_pii`, `:read_financial` permission except the list below |
  | Messages only | Read properties and bookings (with guest names), read and send guest messages, close threads, read templates, read and answer reviews, read channels |
  | Prices & availability only | Read properties, inventory, bookings and channels; read and change rates, availability and restrictions; bulk edits |

  **Never on a key**, whatever the level: `api_key:*`, `webhook:manage`, `member:invite`,
  `member:update_role`, `member:remove`, `role:manage_custom`, `org:update`, `org:delete`,
  `org:transfer_ownership`, `billing:manage`, `impersonation:execute`,
  `channel:read_credentials`, `channel_account:manage`, `channel:delete`,
  `booking:read_payment_instrument`, `payment:capture`, `payment:refund`, `payout:execute`,
  `property:delete`, `guest:erase`, `plugin:install`, `plugin:configure`, `access_credential:*`,
  `audit:read`, `notification:manage_own`.
- **Step-up never applies to a key.** A key cannot re-enter a password, so `withPermission`
  skips the step-up check for it; what needs step-up for a person (payouts, refunds, card
  metadata, channel credentials, deletions, ownership) is on the never-list above, so no key
  can reach it with or without step-up.
- A key is bound to its organization: `x-pms-org` and the org cookie are ignored, there is
  no impersonation, and a revoked key (its grant and service account revoked with it) is a
  `401 invalid_api_key` on the next request. An unknown or malformed `otab_` bearer is the
  same 401, never a fall-through to a cookie session.
- Mandatory: 90-day rotation reminders, per-key rate limits and scopes, optional IP
  allowlist, and a last-used timestamp so dead keys can be found.
- Actions appear in the audit log attributed to the key **and** the human who
  created it: `actor = {type: service_account, id, label: <key name>, createdBy: <user>}`,
  `surface = api | mcp`; the activity log reads "via API key ‘Claude’".
- Still to build: 90-day rotation reminders, per-key rate limits, the per-key IP allowlist.
  `last_used_at` is stamped by the key resolver at most once a minute.

## 2.9 Requirements

- **RBAC-1** Every Server Action and route handler MUST declare its required
  permission through `withPermission`; the build MUST fail on any unwrapped handler
  ([14 §14.3](./14-tech-stack.md#143-the-three-non-negotiable-conditions)).
- **RBAC-2** Authorisation MUST be evaluated server-side per request. UI hiding is a
  convenience, never a control.
- **RBAC-3** List queries MUST filter by scope in SQL, not after fetching. No
  out-of-scope row may leave the database — this includes `*_own` filtering.
- **RBAC-4** Every organization MUST retain at least one active `org_owner`.
- **RBAC-5** No subject may remove or de-escalate their own last grant (matching
  Channex's "user cannot withdraw themself").
- **RBAC-6** Permission changes MUST take effect within 60 seconds for active
  sessions.
- **RBAC-7** Denied requests MUST return `403` with a stable machine-readable code
  and the missing permission — never a message that leaks out-of-scope resources.
- **RBAC-8** The permission catalogue MUST be introspectable at
  `GET /v1/authz/permissions` so plugins and UIs stay in sync.
- **RBAC-9** A dedicated test suite MUST prove that an `owner` subject cannot read
  any row belonging to another owner, through any endpoint, action, export or
  report. This is the isolation guarantee the commercial relationship rests on.
- **RBAC-10** A right to one's own rows only (`⊙`) MUST be refused by the wrapper unless the
  handler declares `ownRows`. The build MUST fail on a handler that declares it without being listed,
  with the reason it is safe, in `scripts/check-handlers.ts`. A browser test MUST ask for every page
  and every address that reads without naming something, as each role, and compare the answers with
  §2.4 (`e2e/m10-roles.spec.ts`).
- **RBAC-11** Nobody may give, change or take away a role that can do more than their own: an
  `org_admin` can neither make somebody an `org_owner` nor remove one, in the page and in the action
  behind it (`mayGive` in `packages/authz`).
- **RBAC-12** No link opens an account that asks for more than a link: with a second factor enabled,
  every way in MUST ask for it, whatever the link was for.
- **RBAC-13** A link of somebody's own opens that person's work and nothing else. Whoever finds it is
  let in, so what it opens is drawn narrowly:
  - It exists only for a person who was added by name and has no account, never for somebody who can
    sign in, and opens the phone page of a `cleaner` or a `maintenance_tech` in the organization that
    made it, whatever else its person is given one day. Rights are cut down where they are read, in
    `withPermission` as in the menu, and one that asks for the password again is refused: there is
    none behind a link.
  - The key is 32 random letters and digits, and stands in the address (`/cleaner/<key>`). The
    database has its SHA-256 and a sealed copy, so that the office can send the same link again.
    Every time it is handed out is in the activity log; the number and the address of the person are
    not. It never stands in the data of a page, in an answer of the API, or in what search engines and
    other sites get to see.
  - A new link MUST end the one before at once, together with the notifications of the phones that
    came by it. Leaving the team ends the last one.
  - An address the office typed is where mails go and nothing else: it may be somebody else's, so
    nobody MAY sign in with it.
