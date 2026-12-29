import type { NextRequest } from "next/server";
import { z } from "zod";
import { Id, LocalDate } from "@pms/core";
import type { Permission, ScopeKind, ScopeRef } from "@pms/authz";
import {
  finished,
  withPermission,
  type ActorCtx,
  type Later,
  type RouteParams,
} from "../with-permission";
import { badRequest } from "../errors";

/**
 * One thing a host does every day, described once (spec 04 §4.7a): the permission it needs,
 * where it lands, its input schema, and the code that does it. The REST route and the MCP tool
 * are two doors onto the same operation, so both pass the same permission, scope and audit.
 */
export interface Op<S extends z.ZodObject = z.ZodObject, O = unknown> {
  /** The MCP tool name. */
  name: string;
  title: string;
  /** Written for the model that calls the tool: what it does, when to use it, what it returns. */
  description: string;
  permission: Permission;
  scope: ScopeKind;
  /** False for reads: MCP clients can run those without asking. */
  write: boolean;
  /** A write that lands on the organization, not one property: it may create the property. */
  orgWide?: boolean;
  /** Cannot be undone from here (a cancellation, a message the guest already read). */
  destructive?: boolean;
  schema: S;
  resolveScope?: (i: z.output<S>) => ScopeRef;
  subject?: (i: z.output<S>) => { kind: string; id: string };
  /** Reads of non-PII data are not written to the audit log. */
  audit?: boolean;
  /** Whether a write was only asked what it would do: then nobody has done anything to put on record. */
  looks?: (i: z.output<S>) => boolean;
  redact?: readonly string[];
  /** The REST door: method, path under the origin, and which input key the `{id}` fills. */
  rest: { method: "GET" | "POST" | "PUT"; path: string; idKey?: string; status?: number };
  /**
   * Does it, or returns what is left to do once the transaction has ended: where somebody else's
   * server is asked, nothing waits for it with a connection to the database in hand (ADR-0007).
   */
  run: (ctx: ActorCtx, input: z.output<S>) => Promise<O | Later<O>>;
}

export const op = <S extends z.ZodObject, O>(o: Op<S, O>): Op<S, O> => o;

// ---- what most inputs are made of -----------------------------------------------------------

/** An id that another call returned. A name in its place is refused with that hint. */
export const id = z
  .string()
  .min(1)
  .max(64)
  .refine((v) => Id.is(v), "not an id: use one that another call returned");

const exists = (iso: string): boolean => {
  try {
    LocalDate.parse(iso);
    return true;
  } catch {
    return false;
  }
};
export const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD")
  .refine(exists, "no such day");

/** An hour on the property's clock. */
export const hour = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "HH:MM");

export const byProperty = (i: { propertyId: string }): ScopeRef => ({
  kind: "property",
  id: i.propertyId,
});

function options<S extends z.ZodObject, O>(o: Op<S, O>) {
  const { looks } = o;
  return {
    scope: o.scope,
    ...(o.resolveScope ? { resolveScope: o.resolveScope } : {}),
    ...(o.subject ? { subject: o.subject } : {}),
    ...(o.audit === false ? { audit: false } : {}),
    ...(looks ? { audit: (i: z.output<S>) => !looks(i) } : {}),
    ...(o.redact ? { redact: o.redact } : {}),
  };
}

function parse<S extends z.ZodObject>(schema: S, raw: unknown): z.output<S> {
  const r = schema.safeParse(raw);
  if (!r.success) throw badRequest("Validation failed", r.error.issues);
  return r.data;
}

/** Call an operation as the current principal (person or API key), through `withPermission`. */
export function invoke<S extends z.ZodObject, O>(o: Op<S, O>, raw: unknown): Promise<O> {
  return withPermission.outside<[z.output<S>], O | Later<O>, O>(
    o.permission,
    options(o),
    (ctx, i) => o.run(ctx, i),
    finished,
  )(parse(o.schema, raw));
}

/** What a REST route spreads into `withPermission.route`: the op's options and its input parser. */
export function restOptions<S extends z.ZodObject, O>(o: Op<S, O>) {
  return {
    ...options(o),
    input: async (req: NextRequest, params: RouteParams): Promise<z.output<S>> => {
      const raw: Record<string, unknown> =
        o.rest.method === "GET"
          ? Object.fromEntries(req.nextUrl.searchParams)
          : ((await req.json().catch(() => {
              throw badRequest("Body must be JSON");
            })) as Record<string, unknown>);
      if (o.rest.idKey && typeof params.id === "string") raw[o.rest.idKey] = params.id;
      return parse(o.schema, raw);
    },
  };
}

/** The REST answer: the op's result as JSON. */
export async function restRun<S extends z.ZodObject, O>(
  o: Op<S, O>,
  ctx: ActorCtx,
  input: z.output<S>,
): Promise<Response | Later<Response>> {
  const said = (result: O): Response =>
    Response.json(result, {
      status: o.rest.status ?? 200,
      headers: { "cache-control": "no-store" },
    });
  const r = await o.run(ctx, input);
  return typeof r === "function" ? async (after) => said(await (r as Later<O>)(after)) : said(r);
}
