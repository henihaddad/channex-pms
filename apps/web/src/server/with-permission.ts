import type { NextRequest } from "next/server";
import { redirect } from "next/navigation";
import { ZodError, type ZodType } from "zod";
import {
  evaluate,
  type Permission,
  type ScopeKind,
  type ScopeRef,
  type RowFilter,
} from "@pms/authz";
import type { Id, AuditActor } from "@pms/core";
import {
  DrizzleAuditWriter,
  DrizzleIdentityRepository,
  evaluated,
  rawRows,
  scopeGraph,
  sql,
  withTenant,
  type Tx,
  type Actor,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { askedPath, via } from "./asked";
import { container } from "./container";
import {
  badRequest,
  forbidden,
  HttpProblem,
  isMalformedId,
  notFound,
  Refusal,
  stepUpRequired,
  unauthorized,
} from "./errors";
import { clientIp, currentLocale, currentOrgId, currentPerson, requestId } from "./session";
import { currentImpersonation } from "./operator";
import { closedToOperator, openWhenSuspended } from "./closed";
import {
  consoleAccess,
  onTheLink,
  passwordCountsFor,
  stateHere,
  type TenantState,
} from "@pms/core";
import { DrizzleOperatorRepository, withoutTenant } from "@pms/db";
import { kickOutbox } from "./outbox-kick";
import { currentApiKey } from "./api-key";

/** What a permission-wrapped handler receives. Everything it needs; nothing it could misuse. */
export interface ActorCtx {
  orgId: Id;
  /** The acting person, or the API key's service account (then `actor.type` is `service_account`). */
  userId: Id;
  actor: Actor;
  tx: Tx;
  audit: DrizzleAuditWriter;
  /** Set when the person holds the right for their own rows only; `ownRows` handlers alone see it. */
  rowFilter?: RowFilter;
  /**
   * May the same person do this too, in full, there or across the organization? For what a page
   * offers, and for a step that touches a second place; the button's own action still checks.
   */
  can: (permission: Permission, target?: ScopeRef) => boolean;
  requestId: string;
  locale: string;
  log: Logger;
}

/** What a handler returns to send the browser to another page once its work is committed. */
class GoTo {
  constructor(readonly path: string) {}
}

/**
 * Send the browser to `path` after the action. A handler returns this instead of calling
 * `redirect()`: that one throws, and a throw rolls back what the handler has just written.
 */
export const goTo = (path: string): GoTo => new GoTo(path);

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
  /**
   * Ask for the password although the role table does not (`!`), or not although it does: for one
   * operation of a sensitive right by which nothing leaves and nothing is lost (spec 02 §2.6).
   */
  stepUp?: boolean;
  /** Redact these input keys from the audit `after` payload. */
  redact?: readonly string[];
  /** Reads of non-PII data are permission-checked but not written to the audit log. Default true. */
  audit?: boolean | ((...args: A) => boolean);
  /**
   * This handler reads and writes nothing but the acting person's own rows, so a right to those
   * alone (`⊙` in the role table, spec 02 §2.4) is enough. Everywhere else such a right is refused
   * (RBAC-10): a query that forgot to narrow itself would show a cleaner every guest there is.
   */
  ownRows?: true;
  /** Set by `withPermission.route`: the route flavour builds its own step-up redirect. */
  routeFlavour?: boolean;
  /** Nobody waits for what this writes: asked for twice a minute, it leaves the outbox alone. */
  kick?: false;
  /**
   * The action lands on the places the acting person owns: the group their own `owner` grant is on
   * (spec 17 §17.5). The grant itself says which, however they signed in and on whichever browser.
   */
  ownGroup?: true;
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
  /**
   * What to answer when the handler throws a `Refusal`: its words, for a page that shows them next
   * to what was asked. Nothing was done and nothing is on record, exactly as with any other error.
   */
  refused?: (words: string) => O;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The group of an owner's own places; nobody else has one, and "" is no group at all. */
const ownedGroup = (
  grants: ReadonlyArray<{ roleKey: string | null; scopeType: string; scopeId: string }>,
): ScopeRef => ({
  kind: "group",
  id: grants.find((g) => g.roleKey === "owner" && g.scopeType === "group")?.scopeId ?? "",
});

const WRAPPED = Symbol.for("pms.wrapped");

/** Why the console is closed, for whoever asks without a page (spec 12 §12.3). */
const closedBecause = (state: TenantState): string => {
  if (state === "expired") return "Trial ended: choose a plan to continue";
  if (state === "offboarding") return "Account closing: an owner can keep it on the billing page";
  return "Account suspended: update the payment method to continue";
};

/**
 * The single authorization chokepoint (spec 14 §14.3, C2; spec 02 RBAC-1..7).
 * Order: parse input → session → tenant transaction → grants → evaluate →
 * step-up → audit (same transaction) → handler. A throw anywhere rolls back, `redirect()`
 * included: a handler that ends on another page returns `goTo(path)`.
 */
export function withPermission<A extends unknown[], O>(
  permission: Permission,
  opts: PermissionOptions<A> & InPlace<O>,
  handler: (ctx: ActorCtx, ...args: A) => Promise<O | GoTo>,
): (...args: A) => Promise<O> {
  const wrapped = async (...rawArgs: A): Promise<O> => {
    const args = rawArgs;
    if (opts.schema) args[0] = parseInput(opts.schema, rawArgs[0]);
    // spec 04 §4.7a: an API key acts as its service account, in the key's organization, with
    // the key's grant; no cookie, no impersonation, no step-up (a key cannot re-enter a password)
    const key = await currentApiKey();
    const person = key ? null : await currentPerson();
    if (!key && !person) throw unauthorized();
    const picked = !key && opts.org ? opts.org(...args) : null;
    if (picked != null && !UUID.test(picked))
      throw new HttpProblem(400, "no_organization", "No organization selected");
    const orgId = key ? (key.orgId as Id) : ((picked as Id | null) ?? (await currentOrgId()));
    if (!orgId) throw new HttpProblem(400, "no_organization", "No organization selected");
    // spec 02 RBAC-13: whoever holds a link is let in, so it opens little, and in one place only
    const link = person?.link ?? null;
    if (link && link.orgId !== orgId) throw forbidden(permission, "a link opens one organization");
    const subjectId = (key ? key.serviceAccountId : person!.userId) as Id;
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
      const closed = closedToOperator(permission, imp.writeApproved);
      if (closed) throw forbidden(permission, closed);
      await withoutTenant(c.db.db, (tx) =>
        new DrizzleOperatorRepository(tx).transcribe(
          imp.id,
          permission,
          rid,
          c.clock.now().toString(),
        ),
      );
    }

    let result: O | GoTo;
    try {
      result = await withTenant(c.db.db, { orgId, actor, requestId: rid }, async (tx) => {
        const repo = new DrizzleIdentityRepository(tx);
        // spec 12 §12.3: a suspended or expired tenant keeps syncing but the console closes, except billing
        const [orgRow] = await rawRows<{ state: TenantState }>(
          tx,
          sql`select state from organization where id = ${orgId}`,
        );
        if (
          orgRow &&
          consoleAccess(stateHere(orgRow.state, c.hosted)) === "billing_only" &&
          !openWhenSuspended(permission)
        )
          throw new HttpProblem(403, "tenant_suspended", closedBecause(orgRow.state));
        const given = imp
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
        const grants = link ? onTheLink(given, orgId) : given;
        const target = opts.ownGroup
          ? ownedGroup(grants)
          : opts.resolveScope
            ? await opts.resolveScope(...args)
            : { kind: "organization" as const, id: orgId };
        const holds = {
          graph: await scopeGraph(tx, orgId),
          now: c.clock.now().toString(),
          grants: evaluated(grants),
        };
        const decision = evaluate({ permission, target, ...holds });
        if (!decision.allow) throw forbidden(decision.missing, decision.reason);
        if (decision.rowFilter && !opts.ownRows) throw forbidden(permission, "own_rows_only");
        const again = opts.stepUp ?? decision.stepUp;
        if (link && again) throw forbidden(permission, "no password behind a link");
        // PMS_STEP_UP=off (a development install) skips only the password re-check
        // an API key never meets step-up: what needs it for a person is never on a key (NEVER_ON_A_KEY)
        if (person?.sessionId && again && c.config.PMS_STEP_UP !== "off") {
          // same transaction: a second connection would deadlock a single-connection driver (PGlite)
          const row = await repo.findSessionById(person.sessionId);
          if (passwordCountsFor(row?.stepUpAt, Date.now()) === 0) throw stepUpRequired(permission);
        }
        const audit = new DrizzleAuditWriter(tx, c.sha256Hex);
        const subject = opts.subject ? opts.subject(...args) : { kind: target.kind, id: target.id };
        if (typeof opts.audit === "function" ? opts.audit(...args) : opts.audit !== false)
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
          can: (other, on = { kind: "organization", id: orgId }) => {
            if (imp && closedToOperator(other, imp.writeApproved)) return false;
            const d = evaluate({ permission: other, target: on, ...holds });
            return d.allow && !d.rowFilter;
          },
        };
        if (decision.rowFilter) ctx.rowFilter = decision.rowFilter;
        return handler(ctx, ...args);
      });
      if (opts.kick !== false) await kickOutbox();
    } catch (e) {
      // a form action that needs step-up sends the browser to re-authenticate and back (spec 02 §2.6)
      if (e instanceof HttpProblem && e.code === "step_up_required" && !opts.routeFlavour) {
        if (opts.passwordNeeded !== undefined) return opts.passwordNeeded;
        redirect(via("/step-up", await askedPath()));
      }
      if (e instanceof Refusal && opts.refused) return opts.refused(e.words);
      throw e;
    }
    if (result instanceof GoTo) redirect(result.path);
    return result;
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
    /**
     * For an address people open themselves, from a mail or a phone: the page that takes them in
     * when it is not for them, instead of a problem in JSON.
     */
    otherwise?: (req: NextRequest) => string;
  },
  handler: (ctx: ActorCtx, input: I, req: NextRequest) => Promise<Response | Later<Response>>,
): RouteHandler {
  const inner = withPermission.outside<[I, NextRequest], Response | Later<Response>, Response>(
    permission,
    { ...opts, auditInput: (input) => input, routeFlavour: true },
    handler,
    finished,
  );
  const routeFn: RouteHandler = async (req, { params }) => {
    try {
      const found = await params;
      return await inner(await readable(() => opts.input(req, found)), req);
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
      if (e instanceof HttpProblem && opts.otherwise)
        return Response.redirect(new URL(opts.otherwise(req), req.nextUrl.origin).toString(), 302);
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

/** The second half of something that asks somebody else's server: it runs with no transaction open. */
export type Later<O> = (after: AfterCtx) => Promise<O>;

/** What a handler came back with, once its second half has run too, where it has one. */
export const finished = async <O>(r: O | Later<O>, after: AfterCtx): Promise<O> =>
  typeof r === "function" ? (r as Later<O>)(after) : r;

/**
 * An action that asks somebody else's server (a model, spec 09 §9.3a). ADR-0007: nothing waits for a
 * network inside a transaction. `read` runs behind the same chokepoint and gathers what the request
 * needs; `act` runs once that transaction has committed and opens a short one only to write.
 */
withPermission.outside = function outside<A extends unknown[], R, O>(
  permission: Permission,
  { passwordNeeded, ...opts }: PermissionOptions<A> & Pick<InPlace<O>, "passwordNeeded">,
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
          write: async (fn) => {
            const written = await withTenant(db.db, { orgId, actor, requestId: rid }, fn);
            // the outbox was asked to look when the first half ended, before any of this was in it
            if (opts.kick !== false) await kickOutbox();
            return written;
          },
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
  if (isMalformedId(e)) return notFound().toResponse();
  // Unexpected: log with stack (never the request body), answer generically.
  console.error(
    "[pms] unhandled error in handler",
    e instanceof Error ? { name: e.name, message: e.message, stack: e.stack, cause: e.cause } : e,
  );
  return new HttpProblem(500, "internal", "Internal error").toResponse();
}

/** What a request asks for, or a 400 that says what is wrong with it: never an error of ours. */
async function readable<I>(read: () => I | Promise<I>): Promise<I> {
  try {
    return await read();
  } catch (e) {
    if (e instanceof ZodError) throw badRequest("Validation failed", e.issues);
    if (e instanceof SyntaxError) throw badRequest("The body is not JSON");
    throw e;
  }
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
    Object.entries(input as Record<string, unknown>)
      // how the framework finds the action a form belongs to: nothing somebody did
      .filter(([k]) => !k.startsWith("$ACTION_"))
      .map(([k, v]) => [k, secret.has(k) ? "[redacted]" : v]),
  );
}

export function isWrapped(fn: unknown): boolean {
  return typeof fn === "function" && WRAPPED in fn;
}
