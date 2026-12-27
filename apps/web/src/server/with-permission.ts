import type { NextRequest } from "next/server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { ZodType } from "zod";
import {
  evaluate,
  type Permission,
  type ScopeKind,
  type ScopeRef,
  type ScopeGraph,
  type RowFilter,
} from "@pms/authz";
import type { Id, AuditActor } from "@pms/core";
import {
  DrizzleAuditWriter,
  DrizzleIdentityRepository,
  rawRows,
  sql,
  withTenant,
  type Tx,
  type Actor,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { container } from "./container";
import { badRequest, forbidden, HttpProblem, stepUpRequired, unauthorized } from "./errors";
import { clientIp, currentLocale, currentOrgId, currentSession, requestId } from "./session";
import { currentImpersonation } from "./operator";
import { consoleAccess, type TenantState } from "@pms/core";
import { DrizzleOperatorRepository, withoutTenant } from "@pms/db";
import { kickOutbox } from "./outbox-kick";
import { currentApiKey } from "./api-key";

/** Permissions that reveal guest PII or message bodies: never available to an impersonating operator (OPCON-1). */
const IMPERSONATION_BLOCKED: ReadonlySet<string> = new Set([
  "booking:read_pii",
  "booking:read_payment_instrument",
  "message:read",
  "message:send",
  "access_credential:read",
  "channel:read_credentials",
  "api_key:create",
  "impersonation:execute",
  "org:transfer_ownership",
  "org:delete",
]);
const isReadPermission = (p: string): boolean =>
  /:(read|read_own|read_financial|read_aggregate)$/.test(p);
/** What a suspended or expired tenant can still do: reach billing, read the org, sign out (§12.3). */
const BILLING_ONLY_ALLOWED: ReadonlySet<string> = new Set([
  "billing:read",
  "billing:manage",
  "org:read",
  "member:read",
  "export:execute",
]);

/** What a permission-wrapped handler receives. Everything it needs; nothing it could misuse. */
export interface ActorCtx {
  orgId: Id;
  /** The acting person, or the API key's service account (then `actor.type` is `service_account`). */
  userId: Id;
  actor: Actor;
  tx: Tx;
  audit: DrizzleAuditWriter;
  /** Row filter the repository must honour (`⊙` cells), if any. */
  rowFilter?: RowFilter;
  requestId: string;
  locale: string;
  log: Logger;
}

export interface PermissionOptions<A extends unknown[]> {
  scope: ScopeKind;
  /** Where the action lands; defaults to the current organization. */
  resolveScope?: (...args: A) => ScopeRef | Promise<ScopeRef>;
  /** Audit subject; defaults to the scope. */
  subject?: (...args: A) => { kind: string; id: string };
  /** Validates the first argument. */
  schema?: ZodType<A[0]>;
  /** What to record as the audit `after` payload; defaults to the first argument. */
  auditInput?: (...args: A) => unknown;
  /** Force step-up even when the role table does not mark the permission `!`. */
  stepUp?: boolean;
  /** Redact these input keys from the audit `after` payload. */
  redact?: readonly string[];
  /** Reads of non-PII data are permission-checked but not written to the audit log. Default true. */
  audit?: boolean;
  /** Set by `withPermission.route`: the route flavour builds its own step-up redirect. */
  routeFlavour?: boolean;
  /**
   * The organization the action lands in, when the person picks it in the form instead of the
   * console's current one (the MCP consent screen, spec 04 §4.7b). A person only: an API key
   * always acts in its own organization. Membership is still the grant check's: no grant in
   * that organization, no permission.
   */
  org?: (...args: A) => string | null | undefined;
}

interface InPlace<O> {
  /**
   * What to answer when the password must be typed again, for a page that asks for it over what
   * the person is doing and then sends the same thing once more (`usePasswordAgain`). Without it
   * the browser goes to the password page and back, and what was typed is lost.
   */
  passwordNeeded?: O;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const WRAPPED = Symbol.for("pms.wrapped");
const STEP_UP_WINDOW_MS = 5 * 60 * 1000;

async function scopeGraph(tx: Tx, orgId: Id): Promise<ScopeGraph> {
  const rows = await rawRows<{ group_id: string; property_id: string }>(
    tx,
    sql`select group_id, property_id from property_group_membership`,
  );
  const groupProperties = new Map<string, Set<string>>();
  for (const r of rows) {
    if (!groupProperties.has(r.group_id)) groupProperties.set(r.group_id, new Set());
    groupProperties.get(r.group_id)!.add(r.property_id);
  }
  return { orgId, groupProperties };
}

/**
 * The single authorization chokepoint (spec 14 §14.3, C2; spec 02 RBAC-1..7).
 * Order: parse input → session → tenant transaction → grants → evaluate →
 * step-up → audit (same transaction) → handler. A throw anywhere rolls back.
 */
export function withPermission<A extends unknown[], O>(
  permission: Permission,
  opts: PermissionOptions<A> & InPlace<O>,
  handler: (ctx: ActorCtx, ...args: A) => Promise<O>,
): (...args: A) => Promise<O> {
  const wrapped = async (...rawArgs: A): Promise<O> => {
    const args = rawArgs;
    if (opts.schema) args[0] = parseInput(opts.schema, rawArgs[0]);
    // spec 04 §4.7a: an API key acts as its service account, in the key's organization, with
    // the key's grant; no cookie, no impersonation, no step-up (a key cannot re-enter a password)
    const key = await currentApiKey();
    const session = key ? null : await currentSession();
    if (!key && !session) throw unauthorized();
    const picked = !key && opts.org ? opts.org(...args) : null;
    if (picked != null && !UUID.test(picked))
      throw new HttpProblem(400, "no_organization", "No organization selected");
    const orgId = key ? (key.orgId as Id) : ((picked as Id | null) ?? (await currentOrgId()));
    if (!orgId) throw new HttpProblem(400, "no_organization", "No organization selected");
    const subjectId = (key ? key.serviceAccountId : session!.userId) as Id;
    const c = await container();
    const [rid, locale, ip] = await Promise.all([requestId(), currentLocale(), clientIp()]);
    // spec 02 §2.7: an operator inside an approved impersonation session acts as that tenant's
    // org_owner-level reader; PII and message bodies stay closed; writes only when approved.
    const imp = key ? null : await currentImpersonation();
    if (imp && imp.orgId !== orgId)
      throw forbidden(permission, "impersonation session is for another organization");
    const actor: Actor = key
      ? {
          type: "service_account",
          id: key.serviceAccountId,
          label: key.name,
          via: key.oauth ? "app" : "api_key",
          ...(key.createdBy ? { createdBy: key.createdBy } : {}),
        }
      : imp
        ? { type: "user", id: subjectId, impersonatedBy: subjectId }
        : { type: "user", id: subjectId };
    if (imp) {
      if (IMPERSONATION_BLOCKED.has(permission))
        throw forbidden(permission, "redacted during impersonation (OPCON-1)");
      if (!imp.writeApproved && !isReadPermission(permission))
        throw forbidden(permission, "impersonation session is read-only");
      await withoutTenant(c.db.db, (tx) =>
        new DrizzleOperatorRepository(tx).transcribe(
          imp.id,
          permission,
          rid,
          c.clock.now().toString(),
        ),
      );
    }

    try {
      const result = await withTenant(c.db.db, { orgId, actor, requestId: rid }, async (tx) => {
        const repo = new DrizzleIdentityRepository(tx);
        // spec 12 §12.3: a suspended or expired tenant keeps syncing but the console closes, except billing
        const [orgRow] = await rawRows<{ state: TenantState }>(
          tx,
          sql`select state from organization where id = ${orgId}`,
        );
        if (
          orgRow &&
          consoleAccess(orgRow.state) === "billing_only" &&
          !BILLING_ONLY_ALLOWED.has(permission)
        )
          throw new HttpProblem(
            403,
            "tenant_suspended",
            orgRow.state === "expired"
              ? "Trial ended: choose a plan to continue"
              : "Account suspended: update the payment method to continue",
          );
        const grants = imp
          ? [
              {
                id: "impersonation" as never,
                orgId: orgId,
                subjectType: "user" as const,
                subjectId,
                roleKey: "org_owner",
                customRoleId: null,
                scopeType: "organization" as const,
                scopeId: orgId,
                overrides: null,
                expiresAt: imp.expiresAt,
                createdBy: null,
              },
            ]
          : await repo.listGrantsForSubject(key ? "service_account" : "user", subjectId);
        const target = opts.resolveScope
          ? await opts.resolveScope(...args)
          : { kind: "organization" as const, id: orgId };
        const decision = evaluate({
          permission,
          target,
          graph: await scopeGraph(tx, orgId),
          now: c.clock.now().toString(),
          grants: grants.map((g) => ({
            role: g.roleKey
              ? (g.roleKey as Parameters<typeof evaluate>[0]["grants"][number]["role"])
              : {
                  custom: {
                    key: "custom",
                    allow: new Set(),
                    stepUp: new Set(),
                    rowFilter: new Map(),
                    grantable: new Set(),
                    maxScope: new Map(),
                  },
                },
            scope: { kind: g.scopeType, id: g.scopeId },
            ...(g.overrides
              ? {
                  overrides: {
                    ...(g.overrides.allow ? { allow: g.overrides.allow as Permission[] } : {}),
                    ...(g.overrides.deny ? { deny: g.overrides.deny as Permission[] } : {}),
                  },
                }
              : {}),
            expiresAt: g.expiresAt,
          })),
        });
        if (!decision.allow) throw forbidden(decision.missing, decision.reason);
        // PMS_STEP_UP=off (a development install) skips only the password re-check
        // an API key never meets step-up: what needs it for a person is never on a key (NEVER_ON_A_KEY)
        if (session && (decision.stepUp || opts.stepUp) && c.config.PMS_STEP_UP !== "off") {
          // same transaction: a second connection would deadlock a single-connection driver (PGlite)
          const row = await repo.findSessionById(session.sessionId);
          const fresh =
            row?.stepUpAt && Date.now() - new Date(row.stepUpAt).getTime() < STEP_UP_WINDOW_MS;
          if (!fresh) throw stepUpRequired(permission);
        }
        const audit = new DrizzleAuditWriter(tx, c.sha256Hex);
        const subject = opts.subject ? opts.subject(...args) : { kind: target.kind, id: target.id };
        if (opts.audit !== false)
          await audit.append({
            orgId,
            actor: actor as AuditActor,
            action: permission,
            subject,
            after: redact(opts.auditInput ? opts.auditInput(...args) : args[0], opts.redact),
            surface: key ? key.surface : "web",
            ...(ip ? { ip } : {}),
            requestId: rid,
            occurredAt: c.clock.now().toString(),
          });
        const ctx: ActorCtx = {
          orgId,
          userId: subjectId,
          actor,
          tx,
          audit,
          requestId: rid,
          locale,
          log: c.log.child({ requestId: rid, orgId }),
        };
        if (decision.rowFilter) ctx.rowFilter = decision.rowFilter;
        return handler(ctx, ...args);
      });
      await kickOutbox();
      return result;
    } catch (e) {
      // a form action that needs step-up sends the browser to re-authenticate and back (spec 02 §2.6)
      if (e instanceof HttpProblem && e.code === "step_up_required" && !opts.routeFlavour) {
        if (opts.passwordNeeded !== undefined) return opts.passwordNeeded;
        const referer = (await headers()).get("referer");
        let next = "/";
        if (referer) {
          const u = new URL(referer);
          next = `${u.pathname}${u.search}`;
        }
        redirect(`/step-up?next=${encodeURIComponent(next)}`);
      }
      throw e;
    }
  };
  return Object.assign(wrapped, { [WRAPPED]: permission });
}

export type RouteParams = Record<string, string | string[] | undefined>;
export type RouteHandler = (
  req: NextRequest,
  ctx: { params: Promise<RouteParams> },
) => Promise<Response>;

/** Route-handler flavour: the same chokepoint, with problem+json on failure. */
withPermission.route = function route<I>(
  permission: Permission,
  opts: PermissionOptions<[I, NextRequest]> & {
    input: (req: NextRequest, params: RouteParams) => I | Promise<I>;
  },
  handler: (ctx: ActorCtx, input: I, req: NextRequest) => Promise<Response>,
): RouteHandler {
  const inner = withPermission<[I, NextRequest], Response>(
    permission,
    { ...opts, auditInput: (input) => input, routeFlavour: true },
    (ctx, input, req) => handler(ctx, input, req),
  );
  const routeFn: RouteHandler = async (req, { params }) => {
    try {
      return await inner(await opts.input(req, await params), req);
    } catch (e) {
      // a browser navigation that needs step-up goes to the re-authentication page and comes back (spec 02 §2.6)
      if (
        e instanceof HttpProblem &&
        e.code === "step_up_required" &&
        req.headers.get("accept")?.includes("text/html")
      ) {
        const to = new URL("/step-up", req.nextUrl.origin);
        to.searchParams.set("next", req.nextUrl.pathname + req.nextUrl.search);
        return Response.redirect(to.toString(), 302);
      }
      return problemResponse(e);
    }
  };
  return Object.assign(routeFn, { [WRAPPED]: permission });
};

/** What an outside call may still do once the transaction that allowed it has ended. */
export interface AfterCtx {
  orgId: Id;
  userId: Id;
  locale: string;
  log: Logger;
  /** A short transaction of its own, in the same organization and as the same person. */
  write: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
}

/**
 * An action that asks somebody else's server (a model, spec 09 §9.3a). ADR-0007: nothing waits for a
 * network inside a transaction. `read` runs behind the same chokepoint and gathers what the request
 * needs; `act` runs once that transaction has committed and opens a short one only to write.
 */
withPermission.outside = function outside<A extends unknown[], R, O>(
  permission: Permission,
  { passwordNeeded, ...opts }: PermissionOptions<A> & InPlace<O>,
  read: (ctx: ActorCtx, ...args: A) => Promise<R>,
  act: (found: R, after: AfterCtx, ...args: A) => Promise<O>,
): (...args: A) => Promise<O> {
  const inner = withPermission<A, { found: R; after: AfterCtx; args: A } | null>(
    permission,
    { ...opts, ...(passwordNeeded === undefined ? {} : { passwordNeeded: null }) },
    async (ctx, ...args) => {
      const { orgId, userId, actor, requestId: rid, locale, log } = ctx;
      const { db } = await container();
      return {
        found: await read(ctx, ...args),
        // the arguments as the schema left them, not as they arrived
        args,
        after: {
          orgId,
          userId,
          locale,
          log,
          write: (fn) => withTenant(db.db, { orgId, actor, requestId: rid }, fn),
        },
      };
    },
  );
  const wrapped = async (...raw: A): Promise<O> => {
    const allowed = await inner(...raw);
    if (allowed === null) return passwordNeeded!;
    return act(allowed.found, allowed.after, ...allowed.args);
  };
  return Object.assign(wrapped, { [WRAPPED]: permission });
};

export function problemResponse(e: unknown): Response {
  if (e instanceof HttpProblem) return e.toResponse();
  if (e instanceof Error && e.name === "DomainError") {
    return new HttpProblem(422, (e as Error & { code: string }).code, e.message).toResponse();
  }
  // Unexpected: log with stack (never the request body), answer generically.
  console.error(
    "[pms] unhandled error in handler",
    e instanceof Error ? { name: e.name, message: e.message, stack: e.stack, cause: e.cause } : e,
  );
  return new HttpProblem(500, "internal", "Internal error").toResponse();
}

function parseInput<I>(schema: ZodType<I>, raw: I): I {
  const r = schema.safeParse(raw);
  if (!r.success) throw badRequest("Validation failed", r.error.issues);
  return r.data;
}

function redact(input: unknown, keys: readonly string[] = []): unknown {
  if (input instanceof FormData)
    input = Object.fromEntries(
      [...input.entries()].map(([k, v]) => [k, typeof v === "string" ? v : "[file]"]),
    );
  if (!input || typeof input !== "object") return input;
  const secret = new Set([...keys, "password", "token", "secret", "refreshToken"]);
  return Object.fromEntries(
    Object.entries(input as Record<string, unknown>).map(([k, v]) => [
      k,
      secret.has(k) ? "[redacted]" : v,
    ]),
  );
}

export function isWrapped(fn: unknown): boolean {
  return typeof fn === "function" && WRAPPED in fn;
}
