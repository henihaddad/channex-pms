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
| Reservations | `booking:read`, `booking:read_pii`, `booking:read_payment_instrument`, `booking:create`, `booking:modify`, `booking:cancel`, `booking:assign_unit`, `booking:check_in_out`, `booking:resolve_unmapped` |
| Access | `access_credential:read`, `access_credential:issue`, `access_credential:revoke` |
| Operations | `turnover:read`, `turnover:read_own`, `turnover:update`, `turnover:assign`, `turnover:complete`, `unit:update_status`, `maintenance:read`, `maintenance:create`, `maintenance:update`, `maintenance:assign`, `block:manage`, `checklist:manage`, `note:create` |
| Finance | `folio:read|update`, `charge:create`, `payment:capture`, `payment:refund`, `invoice:issue`, `tax:manage` |
| Owners | `owner:read`, `owner:create`, `owner:update`, `agreement:read`, `agreement:manage`, `statement:read`, `statement:read_own`, `statement:generate`, `statement:approve`, `statement:send`, `expense:read`, `expense:create`, `expense:approve`, `payout:read`, `payout:execute` |
| Messaging | `message:read`, `message:send`, `message:close_thread`, `template:read|manage`, `automation:manage` |
| Reviews | `review:read`, `review:respond` |
| Insight | `report:read`, `report:read_financial`, `report:read_own`, `export:execute`, `audit:read` |
| Platform | `api_key:read|create|revoke`, `webhook:manage`, `plugin:read|install|configure`, `billing:read|manage`, `impersonation:execute` |

### Sensitive permissions

Never included in any system role; granted deliberately only:

- `booking:read_payment_instrument` — masked card metadata. Gated, audited per read,
  rate-limited per subject.
- `channel:read_credentials` / `channel_account:manage` — OTA credentials and tokens.
- `payout:execute` — moves real money to owners. Step-up auth, and four-eyes where
  the org enables it.
- `impersonation:execute` — see §2.7.
- `org:delete` / `property:delete` — irreversible, step-up auth. The organization's owner holds
  `org:delete` through its own row (*Leave the platform*): a right that nobody holds is a button
  that ends in an error for everybody.

### `*_own` permissions

`turnover:read_own`, `statement:read_own` and `report:read_own` are **row-filtered**
variants: the subject sees only rows they are the assignee or the owner of. They are
enforced in the query, never by post-filtering, and they are what make the `cleaner`
and `owner` roles safe.

The same holds for every `⊙` and every qualified cell of the matrix below (`today`, `limited`, `aggregate`,
`name only`, `own stays`): it is a right to some rows, and only what narrows to those rows answers to it.
Such a handler says so where it declares its permission (`narrows` in `withPermission`): the cleaner's day,
the technician's repairs, the calendar without its bookings, the owner portal. All others refuse. A filter
that a page forgot is then a closed door, not everybody's rows (RBAC-10).

## 2.4 Role → permission matrix

`✓` full · `R` read only · `·` none · `!` granted but requires step-up auth ·
`○` off by default, grantable via override · `⊙` own rows only · a `✓` cell is a superset of the row's `⊙` permissions (a coordinator can open the cleaner app for their own tasks)

| Domain | `org_owner` | `org_admin` | `portfolio_manager` | `property_manager` | `revenue_manager` | `reservations_agent` | `ops_coordinator` | `cleaner` | `maintenance_tech` | `guest_relations` | `finance` | `owner` | `viewer` |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Organization | ✓ | R+update | R | R | R | · | R | · | · | · | R | · | R |
| Leave the platform | ! | · | · | · | · | · | · | · | · | · | · | · | · |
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
| Payment instrument | ! | ! | ○ | ! | · | ! | · | · | · | · | ! | · | · |
| Create / modify / cancel booking | ✓ | ✓ | ✓ | ✓ | ○ | ✓ | · | · | · | · | · | · | · |
| Assign unit, check in/out | ✓ | ✓ | ✓ | ✓ | · | ✓ | ✓ | · | · | · | · | · | · |
| Access credentials | ✓ | ✓ | ✓ | ✓ | · | ✓ | ○ | · | · | ○ | · | · | · |
| Unmapped booking queue | ✓ | ✓ | ✓ | ✓ | ✓ | ○ | · | · | · | · | · | · | · |
| Turnover board | ✓ | ✓ | ✓ | ✓ | · | R | ✓ | ⊙ | · | · | · | R⊙ | R |
| Assign crews / tasks | ✓ | ✓ | ✓ | ✓ | · | · | ✓ | · | · | · | · | · | · |
| Unit status | ✓ | ✓ | ✓ | ✓ | · | ✓ | ✓ | ⊙ | ⊙ | · | · | · | · |
| Maintenance | ✓ | ✓ | ✓ | ✓ | · | create | ✓ | create | ⊙ | · | R | R⊙ + create | R |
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
| Audit log | ✓ | ✓ | R (group) | R (property) | · | · | · | · | · | · | R | · | · |
| API keys & webhooks | ✓ | ✓ | ○ | ○ | · | · | · | · | · | · | · | · | · |
| Plugins | ✓ | ✓ | ○ | ○ | · | · | · | · | · | · | · | · | · |
| Billing | ✓ | · | · | · | · | · | · | · | · | · | R | · | · |

This table is **normative**: `packages/authz/roles.ts` is generated from it and a
test asserts they agree. Changing a cell means changing the spec.

## 2.4a What each role sees

Personas: everybody who works in the console and does not own the business. A menu full of doors that end in
"you don't have access" is a console made for somebody else.

- **Only pages that open.** The menu, the tabs, the settings and the search list what opens for whoever is
  signed in. A section whose own page is closed starts on its first page that opens, and is called what that
  page is called when nothing else is left in it.
- **Everybody starts on a page of theirs**: Today for whoever reads reports, the day's cleans for a cleaner,
  the repairs for a technician, the portal for a property owner.
- **A part that takes another right is left out**, never shown empty or as an error. Names of guests, the
  arrivals and the activity take `booking:read`; "worth doing" takes `ari:bulk_execute`.
- **No link ends at a refusal.** A link to a page that is closed to the reader is not there, and where it is
  the name of something, the name stays as words. The components for links know it by themselves
  (`components/link.tsx`, `LinkButton`), from the same list that draws the menu (`lib/console-map.ts`), so a new
  page needs one line there and nothing where it is linked.
- **A button is there for whoever it works for.** It asks for the right that its own action asks for, so the two
  cannot drift apart (`May` in `components/doors.tsx`).
- **What a role can read and not change** is a page to read and not a form that is broken (`ReadOnly`): it says
  so first, shows every value at full strength, has no buttons to save with, and leaves working what only
  helps to read, such as the choice of another listing or a preview.
- **Nobody is asked for what they can only look at.** The things that "need you" on Today and in the morning
  brief are those that the reader can put right ([11 §11.2a](./11-dashboards-and-analytics.md), DAY-4).
- **A refusal says what it is**: "Your role doesn't include this", that nothing was changed, and who can give
  another role. It never looks like something broke.
- **An invitation says what the role sees**, in one sentence under the choice. A property owner is not on that
  list: their access belongs to one of the owners and is given on that owner's page (§2.2).
- **Somebody who works for two organizations** changes between them in the account menu, a cleaner at the foot
  of their page.

None of this is a control (RBAC-2): each page and each action asks again on the server.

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

- Email + password (Argon2id) plus **TOTP 2FA**, which everybody switches on for themselves (§2.6a);
  WebAuthn/passkeys planned.
- From the fifth wrong password in a row on, passwords are refused for fifteen minutes, and each time
  after that for twice as long; a sign-in link still lets its owner in. A mistyped code is typed again. Wrong
  codes are counted apart, and only a right one starts the count again: knowing the password buys no new
  guesses, and a stranger who doesn't know it closes nothing at the second step.
- **OIDC / SAML SSO** with domain auto-provisioning for larger tenants; SSO group
  claims may map to grants.
- Owners and cleaners get **passwordless magic-link login** by default — they log in
  rarely, and a forgotten password is the main reason an owner portal goes unused.
- A cleaner needs no account at all: a personal link opens a page with their own jobs and nothing
  else ([08 §8.7a](./08-operations-and-turnover.md#87a-a-cleaner-without-an-account)).
- Console users can ask for a **sign-in link** instead of typing the password ("Email
  me a sign-in link"), and at "Forgot?" for one that leads to choosing a new password. The
  answer never says whether the address has an account. An owner-portal link lands in the owner
  portal, a console link in the console, and a link that has been used or has run out on
  the page that sends a new one of the same kind.
- **The second factor stands behind every way in.** A password, a console link and an
  owner-portal link each lead a user with TOTP enabled to the TOTP step, and from there to
  where they were going (RBAC-12). A TOTP challenge token is never accepted as a sign-in
  link.
- **An invitation** says which organization it comes from, for which address and as what,
  before it asks for anything; one that has been used or has run out says that. Accepting it
  makes the account behind the address a member. It signs in only somebody who had no way in
  of their own yet: a new account, or a property owner whom only links let in so far. They
  choose a password there. Whoever has a password or a second factor keeps both, is told that
  they are on the team, and signs in as always.
- Signing in opens the organization this browser was in last, or has just joined; with none of
  those, the first one of theirs.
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
- **Step-up (`!`) actions** require re-authentication within the last 5 minutes and
  are always audited with actor, reason and IP: payment capture/refund, **executing
  an owner payout**, reading card metadata or channel credentials, deleting a
  property or org, transferring ownership, removing the last owner's access.
  A *page* that asks for the password before it opens (payouts, an Airbnb import) is the page the
  person lands on afterwards. An *action* that asks for it has not run yet: the person comes back to
  where they were, is told so, and presses once more.
  An install still in development can set `PMS_STEP_UP=off` to skip the password
  re-check (the permission, scope and audit checks still run); the default is on, and it
  must be on before real customers sign in.
- **Optional four-eyes mode** (per org) for bulk ARI operations above a configurable
  blast radius, and for owner payouts above a configurable amount.
- Enforceable IP allowlists per grant for `service_account` and `platform_operator`.

## 2.6a Your account

Personas: everybody who signs in to the console, a cleaner with an account included. One account opens
every organization somebody works for, so it belongs to the person and not to a role: the page
(*account menu → Your account*) asks for no permission, and nobody else can see or change what is on it.

- **ACC-1 A new password** takes the old one. Whoever forgot it asks for a link at "Forgot?" and has a
  quarter of an hour to choose a new one without the old; somebody who never had one just chooses. A new
  password signs them out everywhere else.
- **ACC-2 Two-step sign-in is switched on in three steps**: the password, a key that an authenticator app
  scans (on a phone a button opens the app with it), and a first code from the app. Before that code has
  come nothing is asked for at sign-in, because a key that nobody scanned would lock its owner out. In the
  app the entry is called OTAbridge.
- **ACC-3 Eight recovery codes** are shown this once, to copy or to keep as a file. Each of them stands in
  for the app one time. The page says how many are left and makes new ones, which end the old. Only their
  hashes are stored.
- **ACC-4 It takes a code to weaken it.** Switching the second step off and making new recovery codes ask
  for a code: somebody else at an open computer has none.
- **ACC-5 Where you're signed in** lists each device ("iPhone", "Windows · Firefox") with when it was used
  last. One of them, or all the others, are signed out from here. Notifications on a phone stop with it
  ([09 §9.13](./09-messaging-and-inbox.md), RING-7). A page that is open there closes when its access token
  runs out, within a quarter of an hour, and the page says so.
- **ACC-6 The mailbox hears of it.** A new password, the second step switched on or off and new recovery
  codes each send a mail, and stand in the activity log of every organization the person works for.
- **ACC-7 The team page says who has it on.** Nobody can switch it off for somebody else. Whoever has lost
  the phone and the codes is invited again under another address.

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
  scope (no escalation by authoring, as for custom roles §2.5):

  | Access level | What the key can do |
  |---|---|
  | Full access | Every permission except the list below |
  | Read only | Every `:read`, `:read_pii`, `:read_financial` permission except the list below |
  | Messages only | Read properties and bookings (with guest names), read and send guest messages, close threads, read templates, read and answer reviews, read channels |
  | Prices & availability only | Read properties, inventory, bookings and channels; read and change rates, availability and restrictions; bulk edits; smart pricing settings |

  **Never on a key**, whatever the level: `api_key:*`, `webhook:manage`, `member:invite`,
  `member:update_role`, `member:remove`, `role:manage_custom`, `org:update`, `org:delete`,
  `org:transfer_ownership`, `billing:manage`, `impersonation:execute`,
  `channel:read_credentials`, `channel_account:manage`, `channel:delete`,
  `booking:read_payment_instrument`, `payment:capture`, `payment:refund`, `payout:execute`,
  `property:delete`, `plugin:install`, `plugin:configure`, `access_credential:*`,
  `audit:read`.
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
- **RBAC-10** A right to one's own rows only (`⊙` and the qualified cells of §2.4) MUST open only handlers
  that declare that they narrow to them; every other handler MUST refuse it as if there were no right.
- **RBAC-11** Who owns the organization is the owners' to say: only an active `org_owner` may invite or
  remove one. An `org_admin` runs everything else.
- **RBAC-12** No link opens an account that asks for more than a link: with a second factor enabled every
  way in MUST ask for it, and accepting an invitation MUST NOT start a session for an account that has a
  password or a second factor.
