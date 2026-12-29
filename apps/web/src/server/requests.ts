import { LocalDate, type Id, type LiveFeedResolution } from "@pms/core";
import {
  DrizzleRoomsRepository,
  enqueueOutbox,
  rawRows,
  sql,
  uuids,
  type BookingRequestRow,
} from "@pms/db";
import { freeForGuest } from "@pms/jobs";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { decimalToMinor } from "@/lib/amounts";
import { container } from "./container";
import { HttpProblem, notFound, Refusal } from "./errors";
import { messaging } from "./inbox";
import { rightsOf } from "./rights";
import type { ActorCtx } from "./with-permission";

/**
 * Airbnb guests who ask before they book (spec 09 §9.12): each request with what the answer
 * depends on, worked out before anybody has to look it up, and the answer itself.
 */
export interface RequestView {
  id: string;
  kind: BookingRequestRow["kind"];
  state: string;
  propertyId: string;
  place: string;
  /** The clock of the place. */
  zone: string;
  guest: string | null;
  threadId: string | null;
  bookingId: string | null;
  from: string | null;
  to: string | null;
  people: { guests: number | null; children: number; infants: number; pets: number };
  currency: string;
  /** What the guest's side of it is worth: a payout for an inquiry, else the price of the stay. */
  worthMinor: number | null;
  /** The same as Airbnb wrote it, when it could not be read as an amount. */
  worthText: string | null;
  /** The calendar's own prices for the same nights, added up; null when one has none. */
  calendarMinor: number | null;
  /** `tight`: free, but only by using nights the place keeps between two stays. */
  room: { free: boolean; tight: boolean; by: string | null } | null;
  /** A change of a stay: the nights it has now. */
  now: { from: string; to: string } | null;
  /** What the guest wrote last. */
  said: string | null;
  respondBy: string | null;
  /** Minutes left to answer; null when Airbnb gave no deadline. */
  minutesLeft: number | null;
  /** Why Airbnb would not take the last answer, in its words. */
  refused: string | null;
  /** Once settled: when, by whom, and whether the answer went out from here at all. */
  answered: { at: string; by: string | null; here: boolean; offerMinor: number | null } | null;
}

/** An answered request stays beside its conversation this long. */
const STAYS_MS = 48 * 3_600_000;

/** Whether a request still belongs beside its conversation: it waits, or it was answered just now. */
export function ofInterest(r: BookingRequestRow, hasStay: boolean, nowMs: number): boolean {
  if (r.state === "open" || r.state === "deciding") return true;
  // once it became the stay, the stay is what there is to see
  if (hasStay && r.kind !== "alteration_request") return false;
  return r.resolvedAt !== null && nowMs - Date.parse(r.resolvedAt) < STAYS_MS;
}

/** Longer than this, the conversation is the better place to read it. */
const SAID_MAX = 400;
/** A request that names no room is looked up in every type of the place, up to this many. */
const TYPES_MAX = 5;

/** The requests with their facts. Only open ones are worked out; the others are history. */
export async function requestViews(
  ctx: ActorCtx,
  rows: readonly BookingRequestRow[],
): Promise<RequestView[]> {
  if (rows.length === 0) return [];
  const places = await rawRows<{ id: string; zone: string; currency: string }>(
    ctx.tx,
    sql`select id, timezone as zone, currency from property where id = any(${uuids([...new Set(rows.map((r) => r.propertyId))])})`,
  );
  const at = new Map(places.map((p) => [p.id, p]));
  const deciders = [...new Set(rows.flatMap((r) => (r.resolvedBy ? [r.resolvedBy] : [])))];
  const names = new Map(
    deciders.length === 0
      ? []
      : (
          await rawRows<{ id: string; name: string }>(
            ctx.tx,
            sql`select id, name from "user" where id = any(${uuids(deciders)})`,
          )
        ).map((u) => [u.id, u.name]),
  );
  const nowMs = (await container()).clock.now().epochMilliseconds;
  const out: RequestView[] = [];
  for (const r of rows) {
    const d = r.details;
    const place = at.get(r.propertyId);
    const currency = d.currency ?? place?.currency ?? "EUR";
    const worthMinor = d.payoutText ? (decimalToMinor(d.payoutText, currency) ?? null) : null;
    const open = r.state === "open";
    const nights = nightsOf(r);
    const answer = r.resolution ?? {};
    out.push({
      id: r.id,
      kind: r.kind,
      state: r.state,
      propertyId: r.propertyId,
      place: r.propertyTitle,
      zone: place?.zone ?? "UTC",
      guest: r.guestName ?? d.guestName ?? null,
      threadId: r.threadId,
      bookingId: r.bookingId,
      from: nights?.from ?? d.checkIn ?? null,
      to: nights?.to ?? d.checkOut ?? null,
      people: {
        guests: d.guests ?? null,
        children: d.children ?? 0,
        infants: d.infants ?? 0,
        pets: d.pets ?? 0,
      },
      currency,
      worthMinor,
      worthText: worthMinor === null ? (d.payoutText ?? null) : null,
      ...(open && nights
        ? await aboutNights(ctx, r, nights, nowMs)
        : { calendarMinor: null, room: null, now: null }),
      said: open ? await lastWords(ctx, r.threadId) : null,
      respondBy: r.respondBy,
      minutesLeft: r.respondBy ? Math.floor((Date.parse(r.respondBy) - nowMs) / 60_000) : null,
      refused:
        open && typeof answer.refused === "string"
          ? answer.refused.replace(/^[a-z_]+\.[a-z_]+: /, "")
          : null,
      answered: r.resolvedAt
        ? {
            at: new Date(r.resolvedAt).toISOString(),
            by: r.resolvedBy ? (names.get(r.resolvedBy) ?? null) : null,
            // our own answers keep what was sent; one given on Airbnb has only its word
            here: "kind" in answer,
            offerMinor:
              typeof answer.totalPrice === "number"
                ? (decimalToMinor(String(answer.totalPrice), currency) ?? null)
                : null,
          }
        : null,
    });
  }
  return out;
}

/** The nights asked for, when the request names real ones. */
function nightsOf(r: BookingRequestRow): { from: string; to: string } | null {
  const { checkIn, checkOut, nights } = r.details;
  if (!checkIn) return null;
  try {
    const from = LocalDate.parse(checkIn);
    const to = checkOut ? LocalDate.parse(checkOut) : nights ? from.plusDays(nights) : null;
    return to && from.isBefore(to) ? { from: from.toString(), to: to.toString() } : null;
  } catch {
    return null;
  }
}

async function aboutNights(
  ctx: ActorCtx,
  r: BookingRequestRow,
  n: { from: string; to: string },
  nowMs: number,
): Promise<Pick<RequestView, "calendarMinor" | "room" | "now">> {
  const types = await rawRows<{ id: string; remote: string | null; asks: number | null }>(
    ctx.tx,
    sql`select rt.id, rt.channex_room_type_id as remote,
          (select case when count(*) = ${n.to}::date - ${n.from}::date then sum((rd.values->>'rate')::bigint)::int end
             from rate_day rd where rd.rate_plan_id = plan.id and rd.date >= ${n.from} and rd.date < ${n.to}
               and (rd.values->>'rate') is not null) as asks
        from room_type rt
        left join lateral (
          select rp.id from rate_plan rp where rp.room_type_id = rt.id and rp.archived_at is null
            and rp.parent_rate_plan_id is null order by rp.created_at, rp.id limit 1
        ) plan on true
        where rt.property_id = ${r.propertyId} and rt.archived_at is null order by rt.created_at, rt.id`,
  );
  const named = types.filter((t) => t.remote !== null && t.remote === r.details.roomTypeId);
  // a request that names no room we know is about any of the place's
  const asked = named.length > 0 ? named : types;
  const [stay] = r.bookingId
    ? await rawRows<{ from: string; to: string; rooms: string[] }>(
        ctx.tx,
        sql`select b.arrival_date::text as "from", b.departure_date::text as "to",
              coalesce((select jsonb_agg(br.id) from booking_room br where br.booking_id = b.id), '[]'::jsonb) as rooms
            from booking b where b.id = ${r.bookingId}`,
      )
    : [];
  return {
    calendarMinor: asked.length === 1 ? asked[0]!.asks : null,
    room:
      asked.length > 0 && asked.length <= TYPES_MAX
        ? await roomFor(
            ctx,
            r,
            asked.map((t) => t.id),
            n,
            new Set(stay?.rooms),
            nowMs,
          )
        : null,
    now: stay ? { from: stay.from, to: stay.to } : null,
  };
}

/** Whether one of the room types has a room on every night, counted as the calendar counts them. */
async function roomFor(
  ctx: ActorCtx,
  r: BookingRequestRow,
  roomTypeIds: string[],
  n: { from: string; to: string },
  own: ReadonlySet<string>,
  nowMs: number,
): Promise<RequestView["room"]> {
  const lastNight = LocalDate.parse(n.to).minusDays(1).toString();
  let tight = false;
  for (const roomTypeId of roomTypeIds) {
    // a stay that would change is not in its own way
    const nights = await freeForGuest(
      ctx.tx,
      ctx.orgId,
      { propertyId: r.propertyId, roomTypeId, from: n.from, to: lastNight, nowMs },
      own,
    );
    if (nights.length === 0 || nights.some((x) => x.available === 0)) continue;
    if (nights.every((x) => x.kept === 0)) return { free: true, tight: false, by: null };
    tight = true;
  }
  if (tight) return { free: true, tight, by: null };
  const { units, stays } = await new DrizzleRoomsRepository(ctx.tx).plan(
    r.propertyId,
    n.from,
    n.to,
  );
  // in a home there is one answer to "who has it"; in a house of many rooms there are many
  const only = units.filter((u) => roomTypeIds.includes(u.roomTypeId)).length <= 1;
  const there = stays.find(
    (s) =>
      s.roomTypeId !== null &&
      roomTypeIds.includes(s.roomTypeId) &&
      s.bookingId !== r.bookingId &&
      s.state !== "no_show",
  );
  return { free: false, tight: false, by: (only && there?.guest) || null };
}

/** The guest's last message, as they wrote it. */
async function lastWords(ctx: ActorCtx, threadId: string | null): Promise<string | null> {
  if (!threadId) return null;
  const latest = await rawRows<{ sealed: string }>(
    ctx.tx,
    sql`select body_enc as sealed from message where thread_id = ${threadId} and author_type = 'guest'
          and kind = 'guest_message' order by sent_at desc, id desc limit 3`,
  );
  const { crypto } = await container();
  for (const m of latest) {
    // a photo comes without words, often right after them
    const text = (await crypto.open(m.sealed)).trim();
    if (text !== "") return text.length > SAID_MAX ? `${text.slice(0, SAID_MAX).trimEnd()}…` : text;
  }
  return null;
}

export interface RequestDesk {
  waiting: RequestView[];
  /** The latest answered first. */
  answered: RequestView[];
  mayAnswer: boolean;
}

/** How many answered requests the page looks back on. */
const ANSWERED = 25;

/** Everything on the requests page. */
export async function requestDesk(ctx: ActorCtx): Promise<RequestDesk> {
  const rows = await (await messaging(ctx)).listRequests({ state: "all" });
  const waits = (r: BookingRequestRow) => r.state === "open" || r.state === "deciding";
  const settled = rows.filter((r) => !waits(r)).slice(0, ANSWERED);
  return {
    waiting: await requestViews(ctx, rows.filter(waits)),
    answered: await requestViews(ctx, settled),
    mayAnswer: (await rightsOf(ctx))("booking:modify"),
  };
}

export interface RequestsNeed {
  count: number;
  /** The one that ends first. */
  first: RequestView;
}

/** Who waits for an answer, for the top of Today; null when nobody asks. */
export async function requestsNeed(ctx: ActorCtx): Promise<RequestsNeed | null> {
  const open = (await (await messaging(ctx)).listRequests({ state: "open" })).filter(
    (r) => r.state === "open",
  );
  const [first] = await requestViews(ctx, open.slice(0, 1));
  return first ? { count: open.length, first } : null;
}

/** Why a host turns a guest down, in Airbnb's own four (docs: airbnb-api). */
export const DECLINE_REASONS = [
  "dates_not_available",
  "not_a_good_fit",
  "waiting_for_better_reservation",
  "not_comfortable",
] as const;
export type DeclineReason = (typeof DECLINE_REASONS)[number];

export const RequestAnswer = z.object({
  propertyId: z.uuid(),
  requestId: z.uuid(),
  answer: z.enum(["accept", "decline", "preapprove", "offer", "withdraw"]),
  /** With a pre-approval: nobody else can book these nights on Airbnb while the guest decides. */
  hold: z.boolean().optional(),
  /** The offer: the price of the whole stay in whole units of the currency. */
  total: z.number().int().positive().max(100_000_000).optional(),
  reason: z.enum(DECLINE_REASONS).optional(),
  message: z.string().trim().max(2000).optional(),
});
export type RequestAnswer = z.infer<typeof RequestAnswer>;

/** What Airbnb is told; null when it takes no such answer to this kind of request. */
export function resolutionOf(
  kind: BookingRequestRow["kind"],
  a: Omit<RequestAnswer, "propertyId" | "requestId">,
): LiveFeedResolution | null {
  if (kind === "inquiry") {
    if (a.answer === "preapprove")
      return { kind, type: "preapproval", blockInstantBooking: a.hold === true };
    return a.answer === "offer" && a.total !== undefined
      ? { kind, type: "special_offer", totalPrice: a.total }
      : null;
  }
  if (kind === "reservation_request") {
    if (a.answer === "accept") return { kind, accept: true };
    if (a.answer !== "decline") return null;
    return {
      kind,
      accept: false,
      ...(a.reason ? { reason: a.reason } : {}),
      ...(a.message ? { messageToGuest: a.message } : {}),
    };
  }
  if (a.answer === "accept" || a.answer === "decline") return { kind, accept: a.answer };
  return a.answer === "withdraw" ? { kind, accept: "cancel" } : null;
}

/**
 * Answer a request. The decision is recorded here and the worker carries it to Airbnb
 * (ADR-0007). An answer is final there: the second of two people is told so, not obeyed.
 */
export async function answerRequest(ctx: ActorCtx, i: RequestAnswer): Promise<BookingRequestRow> {
  const repo = await messaging(ctx);
  const t = await getTranslations({ locale: ctx.locale, namespace: "requests" });
  const r = await repo.request(i.requestId);
  if (!r || r.propertyId !== i.propertyId) throw notFound();
  const resolution = resolutionOf(r.kind, i);
  if (!resolution)
    throw new HttpProblem(
      422,
      "unsupported",
      `Airbnb takes no "${i.answer}" for this`,
      KIND_TAKES[r.kind],
    );
  const now = (await container()).clock.now().toString();
  const recorded =
    r.state === "open" &&
    (await repo.markRequestDeciding(r.id, {
      resolution: { ...resolution },
      // an API key is nobody who can be named here; the activity log has it
      byUserId: ctx.actor.type === "user" ? ctx.userId : null,
      nowIso: now,
    }));
  if (!recorded) throw new Refusal(409, "already_answered", t("already"));
  await enqueueOutbox(ctx.tx, {
    type: "request.resolve",
    orgId: ctx.orgId as Id,
    aggregate: { kind: "booking_request", id: r.id as Id },
    payload: { requestId: r.id, propertyId: r.propertyId },
    occurredAt: now,
    // a second answer, after one Airbnb would not take, is an event of its own
    dedupeKey: `request.resolve:${r.id}:${Date.parse(now)}`,
  });
  return { ...r, state: "deciding" };
}

/** What each kind can be answered with, for whoever sends something else. */
const KIND_TAKES: Record<BookingRequestRow["kind"], string> = {
  inquiry: "An inquiry takes preapprove, or offer with a total; to say no, write to the guest",
  reservation_request: "A request to book takes accept or decline",
  alteration_request: "A change of a stay takes accept, decline or withdraw",
};
