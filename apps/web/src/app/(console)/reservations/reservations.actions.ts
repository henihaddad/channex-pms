"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import {
  autoAssign,
  checkSellable,
  directBookingChange,
  Id,
  ownBooking,
  parseAmount,
  splitFullName,
  spreadTotal,
  timeOfDay,
  type StayChoices,
  type StayEnding,
} from "@pms/core";
import {
  comesSql,
  DrizzleBillingRepository,
  DrizzleBookingEngineRepository,
  DrizzleBookingRepository,
  DrizzleMessagingRepository,
  DrizzleOperationsRepository,
  DrizzlePropertyRepository,
  DrizzleReservationRepository,
  type FolioView,
  type GuestHome,
  type ListPill,
  lockInventory,
  rawRows,
  type ReservationDetail,
  type ReservationFilters,
  type ReservationRow,
  saveArrivalHour,
  sql,
  type TaskRow,
  unitChoices,
} from "@pms/db";
import {
  cancellationToday,
  followStay,
  freeNights,
  issueCredential,
  markNoShow,
  noShowToday,
  recomputeAvailability,
  replanAround,
  takeBackNoShow,
  talkAbout,
  type NoShowProblem,
  type StaffMoneyView,
  type WhichRoom,
} from "@pms/jobs";
import { withPermission, type ActorCtx } from "@/server/with-permission";
import { moneyOf } from "@/server/guest-money";
import {
  applyDirect,
  cancelDirectBooking,
  cancelTerms,
  choicesOf,
  createStaffBooking,
  moneyActor,
  staffCheck,
  staffPlan,
  type StaffPlan,
  type Unwanted,
} from "@/server/reservations";
import {
  guestHere,
  guestToBook,
  returningGuests,
  type GuestHere,
  type ReturningGuest,
} from "@/server/guests";
import { channelTeller, feeWaived } from "@/server/channel-reports";
import { absencesOf, type Absences } from "@/server/no-shows";
import { outside } from "@/server/outside";
import { engineDeps } from "@/server/booking-engine";
import { container, opsDeps } from "@/server/container";
import { whereabouts, type Whereabouts } from "@/server/moves";
import { portfolioToday } from "@/server/portfolio-day";
import { HttpProblem } from "@/server/errors";
import { textOf } from "@/server/fields";
import { dayMonth, exactMoney } from "@/lib/format";
import { guestLines } from "./guests/words";
import { groupSellReasons } from "./sell-reasons";

/** Property scope comes from the form (no database round trip before the transaction); the handler verifies the booking belongs to it. */
const bookingScope = {
  scope: "property" as const,
  resolveScope: (fd: FormData) => ({ kind: "property" as const, id: String(fd.get("propertyId")) }),
};
async function assertBookingInProperty(ctx: ActorCtx, fd: FormData): Promise<string> {
  const bookingId = String(fd.get("bookingId"));
  const [b] = await rawRows<{ property_id: string }>(
    ctx.tx,
    sql`select property_id from booking where id = ${bookingId}`,
  );
  if (!b || b.property_id !== String(fd.get("propertyId")))
    throw new HttpProblem(404, "not_found", "Reservation not found in this property");
  return bookingId;
}
const reservations = (ctx: ActorCtx, c: Awaited<ReturnType<typeof container>>) =>
  new DrizzleReservationRepository(ctx.tx, ctx.orgId, c.crypto);

/** The sellability check's reasons in the host's language, one sentence per kind. */
async function sellReasonWords(ctx: ActorCtx, reasons: readonly string[]): Promise<string[]> {
  if (reasons.length === 0) return [];
  const t = await getTranslations({ locale: ctx.locale, namespace: "reservations.sellReasons" });
  return groupSellReasons(reasons).map((r) =>
    r.kind === "other"
      ? r.raw
      : t(r.kind, {
          dates: r.dates.map((d) => dayMonth(d, ctx.locale)).join(", "),
          n: r.n ?? 0,
        }),
  );
}

async function bookingCurrency(ctx: ActorCtx, bookingId: string): Promise<string> {
  const [b] = await rawRows<{ currency: string }>(
    ctx.tx,
    sql`select currency from booking where id = ${bookingId}`,
  );
  return b?.currency ?? "EUR";
}

export const listReservations = withPermission<
  [ReservationFilters],
  {
    rows: ReservationRow[];
    total: number;
    /** The list's filter pills and how many bookings each holds. */
    pills: Record<ListPill, number>;
    /** Property-local today, for "arrives in 11 days". */
    today: string;
    views: Array<{ id: string; name: string; filters: Record<string, unknown> }>;
    /** The channels this organization has reservations from, for the channel filter. */
    channels: string[];
  }
>("booking:read", { scope: "organization", audit: false }, async (ctx, filters) => {
  const c = await container();
  const repo = reservations(ctx, c);
  const today = await portfolioToday(ctx);
  return {
    ...(await repo.list(filters, today)),
    pills: await repo.pillCounts(today),
    today,
    views: await repo.savedViews(ctx.userId, "reservations"),
    channels: (
      await rawRows<{ ota_name: string }>(
        ctx.tx,
        sql`select distinct ota_name from booking where ota_name is not null and ota_name <> '' order by ota_name`,
      )
    ).map((r) => r.ota_name),
  };
});

export const saveViewAction = withPermission<[FormData], void>(
  "booking:read",
  { scope: "organization", subject: (fd) => ({ kind: "saved_view", id: String(fd.get("name")) }) },
  async (ctx, fd) => {
    const c = await container();
    await reservations(ctx, c).saveView(
      Id.next(),
      ctx.userId,
      "reservations",
      String(fd.get("name")),
      JSON.parse(String(fd.get("filters") || "{}")) as Record<string, unknown>,
    );
    revalidatePath("/reservations");
  },
);

export interface ReservationView {
  detail: ReservationDetail;
  tasks: TaskRow[];
  credentials: Awaited<ReturnType<DrizzleOperationsRepository["activeCredentials"]>>;
  folios: FolioView[];
  notes: Awaited<ReturnType<DrizzleOperationsRepository["notesFor"]>>;
  /** For each room, the units of its type: free, somebody else's, or closed. */
  units: Map<string, Array<{ id: string; name: string; free: boolean; guest: string | null }>>;
  /** The property-local date. */
  today: string;
  /** Where the stay has been, whether it is still elsewhere than sold, and what it collides with. */
  whereabouts: Whereabouts;
  /** What it costs, what came in, and what happens next (spec 08 §8.9). */
  money: StaffMoneyView;
  /** What can still be done to it: nothing but its money once the guest has left. */
  open: StayChoices;
  /** What cancelling it today comes to; null when that is done at the channel, or no longer is. */
  cancelling: StayEnding | null;
  /** What can be said about guests who have not come, for somebody who may say it. */
  absences: Absences;
  /** What the channel that sold it knows and can be told; null for one that does not listen. */
  talk: Awaited<ReturnType<typeof talkAbout>>;
  /** Who the guest is here, whether they are welcome, and what was written about them (GST-5). */
  guest: GuestHere | null;
  can: {
    move: boolean;
    cancel: boolean;
    checkIn: boolean;
    /** Ask for money, charge a card, record a payment. */
    collect: boolean;
    refund: boolean;
    charge: boolean;
    invoice: boolean;
    split: boolean;
    /** Write a note, or down when they come. */
    note: boolean;
  };
}

export const loadReservation = withPermission<[string], ReservationView>(
  "booking:read",
  { scope: "organization", audit: false },
  async (ctx, id) => {
    const c = await container();
    const detail = await reservations(ctx, c).detail(id);
    if (!detail) throw new HttpProblem(404, "not_found", "Reservation not found");
    const ops = new DrizzleOperationsRepository(ctx.tx, ctx.orgId);
    const today = c.clock.today(detail.timezone).toString();
    const money = (await moneyOf(ctx, id))!;
    const may = (permission: Parameters<ActorCtx["can"]>[0]) =>
      ctx.can(permission, { kind: "property", id: detail.propertyId });
    return {
      detail,
      tasks: await ops.tasksForBooking(id),
      credentials: await ops.activeCredentials(id),
      folios: await new DrizzleBillingRepository(ctx.tx, ctx.orgId).foliosForBooking(id),
      notes: await ops.notesFor("booking", id),
      units: await unitsOf(ctx, c, id),
      today,
      whereabouts: await whereabouts(ctx, id),
      money,
      open: choicesOf(detail, today),
      cancelling: await cancelTerms(ctx, detail, today),
      absences: await absencesOf(ctx, detail, today),
      talk: await talkAbout(c, ctx.tx, ctx.orgId, id),
      guest: detail.guest && (await guestHere(ctx, detail.guest.id)),
      can: {
        move: may("booking:modify"),
        cancel: may("booking:cancel"),
        checkIn: may("booking:check_in_out"),
        collect: may("payment:capture"),
        refund: may("payment:refund"),
        charge: may("charge:create"),
        invoice: may("invoice:issue"),
        split: may("folio:update"),
        note: may("note:create"),
      },
    };
  },
);

async function unitsOf(
  ctx: ActorCtx,
  c: Awaited<ReturnType<typeof container>>,
  bookingId: string,
): Promise<ReservationView["units"]> {
  const choices = await unitChoices(ctx.tx, bookingId);
  const others = [...choices.values()].flat().flatMap((u) => (u.bookingId ? [u.bookingId] : []));
  const guests = await reservations(ctx, c).shortNames([...new Set(others)]);
  return new Map(
    [...choices].map(([room, units]) => [
      room,
      units.map((u) => ({
        id: u.id,
        name: u.name,
        free: !u.closed && u.bookingId === null,
        guest: u.bookingId ? (guests.get(u.bookingId)?.short ?? null) : null,
      })),
    ]),
  );
}

/** Guest PII: permission-checked and audited per view (spec 08 §8.2). */
export type GuestContactDetails = NonNullable<
  Awaited<ReturnType<DrizzleReservationRepository["guestPii"]>>
> &
  GuestHome;

export const revealGuestPii = withPermission<
  [{ bookingId: string; guestId: string }],
  GuestContactDetails | null
>(
  "booking:read_pii",
  { scope: "organization", subject: (i) => ({ kind: "guest", id: i.guestId }) },
  async (ctx, { bookingId, guestId }) => {
    const repo = reservations(ctx, await container());
    const guest = await repo.guestPii(guestId);
    return guest && { ...guest, ...(await repo.guestHome(bookingId)) };
  },
);

export interface BookingConversation {
  threadId: string;
  propertyId: string;
  channel: string;
  /** When what was said until then was erased (spec 08 GST-6). */
  erasedAt: string | null;
  messages: Array<{
    id: string;
    direction: "inbound" | "outbound";
    author: string | null;
    body: string;
    sentAt: string;
  }>;
}

/** The booking's thread on its detail page (spec 08 §8.2 Messages): the last few messages, read under `message:read` and audited; it does not mark the thread read. */
export const loadBookingConversation = withPermission<[string], BookingConversation | null>(
  "message:read",
  { scope: "organization", subject: (id) => ({ kind: "booking", id }) },
  async (ctx, bookingId) => {
    const c = await container();
    const repo = new DrizzleMessagingRepository(ctx.tx, ctx.orgId, c.crypto);
    const thread = await repo.threadForBooking(bookingId);
    if (!thread) return null;
    const d = await repo.detail(thread.id, c.clock.now().toString());
    if (!d) return null;
    return {
      threadId: d.id,
      propertyId: d.propertyId,
      channel: d.provider,
      erasedAt: d.erasedAt,
      messages: d.messages
        .filter((m) => m.kind === "guest_message" && m.authorType !== "system")
        .slice(-4)
        .map((m) => ({
          id: m.id,
          direction: m.direction === "inbound" ? "inbound" : "outbound",
          author: m.authorName,
          body: m.body,
          sentAt: m.sentAt,
        })),
    };
  },
);

/**
 * Open the guest portal as the guest (shortcut O): the mailed link is stored only as a hash, so
 * staff get a fresh one-hour session for this booking. Under `booking:read_pii`, audited.
 */
export const openGuestPortalAction = withPermission<[{ bookingId: string }], { url: string }>(
  "booking:read_pii",
  { scope: "organization", subject: (i) => ({ kind: "booking", id: i.bookingId }) },
  async (ctx, { bookingId }) => {
    const c = await container();
    const [b] = await rawRows<{ id: string }>(
      ctx.tx,
      sql`select id from booking where id = ${bookingId}`,
    );
    if (!b) throw new HttpProblem(404, "not_found", "Reservation not found");
    const token = c.crypto.randomToken(32);
    await new DrizzleBookingEngineRepository(ctx.tx, ctx.orgId, c.crypto).createGuestSession(
      bookingId,
      c.crypto.sha256Hex(token),
      new Date(Date.parse(c.clock.now().toString()) + 3_600_000).toISOString(),
    );
    return { url: `/guest?token=${token}` };
  },
);

/** Payment instrument metadata: step-up gated, audited per view (PCI-5). */
export const revealInstrument = withPermission<
  [{ bookingId: string }],
  ReservationDetail["instruments"]
>(
  "booking:read_payment_instrument",
  { scope: "organization", subject: (i) => ({ kind: "booking", id: i.bookingId }) },
  async (ctx, { bookingId }) => {
    const c = await container();
    return (await reservations(ctx, c).detail(bookingId))?.instruments ?? [];
  },
);

export const acknowledgeAction = withPermission<[FormData], void>(
  "booking:read",
  {
    scope: "organization",
    subject: (fd) => ({ kind: "booking", id: String(fd.get("bookingId")) }),
  },
  async (ctx, fd) => {
    const c = await container();
    await reservations(ctx, c).acknowledge(
      String(fd.get("bookingId")),
      String(fd.get("revisionId")),
      ctx.userId,
    );
    revalidatePath(`/reservations/${String(fd.get("bookingId"))}`);
  },
);

/**
 * What anybody who works with bookings may note down on one, whoever may change it: a guest says to
 * whoever answers the phone when they come. The words stay out of the log, which is never erased.
 */
const aboutBooking = {
  ...bookingScope,
  subject: (fd: FormData) => ({ kind: "booking", id: String(fd.get("bookingId")) }),
  redact: ["body"],
};

export const addNoteAction = withPermission<[FormData], void>(
  "note:create",
  aboutBooking,
  async (ctx, fd) => {
    const bookingId = await assertBookingInProperty(ctx, fd);
    const body = textOf(fd, "body");
    if (body)
      await new DrizzleOperationsRepository(ctx.tx, ctx.orgId).addNote({
        subjectType: "booking",
        subjectId: bookingId,
        body,
        authorId: ctx.userId,
        pinned: fd.get("pinned") === "on",
        readers: fd.get("cleaners") === "on" ? "cleaners" : "staff",
      });
    revalidatePath(`/reservations/${bookingId}`);
  },
);

export const removeNoteAction = withPermission<[FormData], void>(
  "note:create",
  aboutBooking,
  async (ctx, fd) => {
    const bookingId = await assertBookingInProperty(ctx, fd);
    await new DrizzleOperationsRepository(ctx.tx, ctx.orgId).removeNote(
      "booking",
      bookingId,
      String(fd.get("noteId")),
    );
    revalidatePath(`/reservations/${bookingId}`);
  },
);

/** When the guest is expected, as somebody here was told (spec 05 BK-12); empty when nobody knows. */
export const setArrivalHourAction = withPermission<[FormData], { error?: string }>(
  "note:create",
  aboutBooking,
  async (ctx, fd) => {
    const bookingId = await assertBookingInProperty(ctx, fd);
    const typed = String(fd.get("arrivalHour") ?? "").trim();
    const hour = timeOfDay(typed);
    if (typed && !hour) {
      const t = await getTranslations({ locale: ctx.locale, namespace: "reservations.arrival" });
      return { error: t("unreadable") };
    }
    await saveArrivalHour(ctx.tx, bookingId, hour);
    revalidatePath(`/reservations/${bookingId}`);
    return {};
  },
);

/**
 * Assign or move a unit of the same type (spec 08 §8.4). Only one nobody else has on these nights:
 * the page shows the others as taken, and somebody may be faster.
 */
export const assignUnitAction = withPermission<[{ error?: string }, FormData], { error?: string }>(
  "booking:assign_unit",
  {
    scope: "property",
    resolveScope: (_p, fd) => bookingScope.resolveScope(fd),
    subject: (_p, fd) => ({ kind: "booking_room", id: String(fd.get("bookingRoomId")) }),
  },
  async (ctx, _prev, fd) => {
    const bookingId = await assertBookingInProperty(ctx, fd);
    const roomId = String(fd.get("bookingRoomId"));
    const unitId = String(fd.get("unitId") || "") || null;
    const [room] = await lockedRooms(ctx, bookingId, roomId);
    const choice = (await unitChoices(ctx.tx, bookingId)).get(roomId)?.find((u) => u.id === unitId);
    if (!room || (unitId && (!choice || choice.closed || choice.bookingId))) {
      const t = await getTranslations({ locale: ctx.locale, namespace: "reservations.rooms" });
      return { error: t("unitTaken") };
    }
    await assignUnits(ctx, bookingId, [{ ...room, to: unitId }]);
    revalidatePath(`/reservations/${bookingId}`);
    return {};
  },
);

/** The rooms of a booking and their units, with the rooms' types ours until the end of the transaction. */
async function lockedRooms(ctx: ActorCtx, bookingId: string, roomId?: string) {
  const read = () =>
    rawRows<{ id: string; roomTypeId: string | null; unitId: string | null }>(
      ctx.tx,
      sql`select id, room_type_id as "roomTypeId", assigned_unit_id as "unitId" from booking_room where booking_id = ${bookingId} ${roomId ? sql`and id = ${roomId}` : sql``}`,
    );
  await lockInventory(
    ctx.tx,
    (await read()).flatMap((r) => (r.roomTypeId ? [r.roomTypeId] : [])),
  );
  return read();
}

/** Puts rooms of a booking into units; cleaning and, for a guest who changes rooms, the door code follow. */
async function assignUnits(
  ctx: ActorCtx,
  bookingId: string,
  rooms: ReadonlyArray<{ id: string; unitId: string | null; to: string | null }>,
): Promise<void> {
  const c = await container();
  const changed = rooms.filter((r) => r.to !== r.unitId);
  for (const r of changed) await reservations(ctx, c).assignUnit(r.id, r.to);
  const deps = await opsDeps(ctx.log);
  const [b] = await rawRows<{ propertyId: string }>(
    ctx.tx,
    sql`select property_id as "propertyId" from booking where id = ${bookingId}`,
  );
  if (b) await replanAround(deps, ctx.tx, ctx.orgId, [b.propertyId]);
  if (changed.some((r) => r.unitId !== null && r.to !== null))
    await followStay(deps, ctx.tx, ctx.orgId, {
      bookingId,
      moved: true,
      goesOn: true,
      why: "room changed",
    });
}

export const autoAssignAction = withPermission<[FormData], void>(
  "booking:assign_unit",
  { ...bookingScope, subject: (fd) => ({ kind: "booking", id: String(fd.get("bookingId")) }) },
  async (ctx, fd) => {
    const bookingId = await assertBookingInProperty(ctx, fd);
    const c = await container();
    await lockedRooms(ctx, bookingId);
    const d = (await reservations(ctx, c).detail(bookingId))!;
    const ops = new DrizzleOperationsRepository(ctx.tx, ctx.orgId);
    const units = await ops.unitIds(d.propertyId);
    // guests who have a unit already, and units that are closed
    const busy = await rawRows<{ unit_id: string; from: string; to: string; booking_id: string }>(
      ctx.tx,
      sql`select br.assigned_unit_id as unit_id, br.checkin_date::text as "from", br.checkout_date::text as "to", br.booking_id::text from booking_room br join booking b on b.id = br.booking_id where b.property_id = ${d.propertyId} and b.status <> 'cancelled' and ${comesSql()} and br.assigned_unit_id is not null
        union all select k.unit_id, k.date_from::text, k.date_to::text, '' from unit_block k where k.property_id = ${d.propertyId} and k.unit_id is not null and k.cancelled_at is null and k.reduces_availability`,
    );
    const suggestions = autoAssign(
      d.rooms
        .filter((r) => r.roomTypeId && r.stayState !== "no_show")
        .map((r) => ({
          bookingId,
          bookingRoomId: r.id,
          roomTypeId: r.roomTypeId!,
          checkinDate: r.checkinDate,
          checkoutDate: r.checkoutDate,
          currentUnitId: r.assignedUnitId,
        })),
      units.map((u) => ({
        id: u.id,
        roomTypeId: u.roomTypeId,
        attributes: u.attributes,
        status: u.status,
        busy: busy
          .filter((b) => b.unit_id === u.id)
          .map((b) => ({ from: b.from, to: b.to, bookingId: b.booking_id })),
      })),
    );
    const had = new Map(d.rooms.map((r) => [r.id, r.assignedUnitId]));
    await assignUnits(
      ctx,
      bookingId,
      suggestions.flatMap((s) =>
        s.unitId
          ? [{ id: s.bookingRoomId, unitId: had.get(s.bookingRoomId) ?? null, to: s.unitId }]
          : [],
      ),
    );
    for (const w of suggestions.flatMap((s) => s.warnings))
      await new DrizzleOperationsRepository(ctx.tx, ctx.orgId).addNote({
        subjectType: "booking",
        subjectId: bookingId,
        body: `Auto-assign: ${w}`,
        authorId: ctx.userId,
      });
    revalidatePath(`/reservations/${bookingId}`);
  },
);

export const issueCredentialAction = withPermission<
  [FormData],
  { value: string; validFrom: string; validTo: string }
>(
  "access_credential:issue",
  { ...bookingScope, subject: (fd) => ({ kind: "booking", id: String(fd.get("bookingId")) }) },
  async (ctx, fd) => {
    await assertBookingInProperty(ctx, fd);
    const c = await container();
    const bookingId = String(fd.get("bookingId"));
    const d = (await reservations(ctx, c).detail(bookingId))!;
    const unitId =
      d.rooms[0]?.assignedUnitId ??
      (await new DrizzleOperationsRepository(ctx.tx, ctx.orgId).unitIds(d.propertyId))[0]?.id ??
      null;
    const r = await issueCredential(await opsDeps(ctx.log), ctx.tx, ctx.orgId, {
      propertyId: d.propertyId,
      bookingId,
      unitId,
      type: String(fd.get("type") || "door_code") as
        "door_code" | "lockbox" | "smart_lock" | "key_handover",
      timezone: d.timezone,
      arrivalDate: d.arrivalDate,
      departureDate: d.departureDate,
      issuedBy: ctx.userId,
    });
    revalidatePath(`/reservations/${bookingId}`);
    return { value: r.value, validFrom: r.validFrom, validTo: r.validTo };
  },
);

export const revokeCredentialAction = withPermission<[FormData], void>(
  "access_credential:revoke",
  {
    ...bookingScope,
    subject: (fd) => ({ kind: "access_credential", id: String(fd.get("credentialId")) }),
  },
  async (ctx, fd) => {
    await assertBookingInProperty(ctx, fd);
    const c = await container();
    const ops = new DrizzleOperationsRepository(ctx.tx, ctx.orgId);
    const cred = (await ops.activeCredentials(String(fd.get("bookingId")))).find(
      (x) => x.id === String(fd.get("credentialId")),
    );
    if (cred) await c.lock.revoke({ unitRef: cred.unitId ?? "", providerRef: cred.providerRef });
    await ops.revokeCredential(
      String(fd.get("credentialId")),
      String(fd.get("reason") || "revoked by staff"),
    );
    revalidatePath(`/reservations/${String(fd.get("bookingId"))}`);
  },
);

/** Reveal a code: audited per view, never logged (spec 08 §8.2). */
export const revealCredential = withPermission<
  [{ bookingId: string; credentialId: string }],
  string | null
>(
  "access_credential:read",
  { scope: "organization", subject: (i) => ({ kind: "access_credential", id: i.credentialId }) },
  async (ctx, { credentialId }) => {
    const c = await container();
    const sealed = await new DrizzleOperationsRepository(ctx.tx, ctx.orgId).credentialSecret(
      credentialId,
    );
    return sealed ? c.crypto.open(sealed) : null;
  },
);

export const stayStateAction = withPermission<[FormData], void>(
  "booking:check_in_out",
  {
    ...bookingScope,
    subject: (fd) => ({ kind: "booking_room", id: String(fd.get("bookingRoomId")) }),
  },
  async (ctx, fd) => {
    const { bookingId, bookingRoomId } = await roomNamed(ctx, fd);
    const repo = reservations(ctx, await container());
    const state = fd.get("state") === "checked_out" ? "checked_out" : "checked_in";
    await repo.setStayState(bookingRoomId, state, ctx.userId);
    const room = (await repo.detail(bookingId))!.rooms.find((r) => r.id === bookingRoomId);
    if (room?.stayState === "checked_out" && room.assignedUnitId)
      await new DrizzleOperationsRepository(ctx.tx, ctx.orgId).setUnitStatus(
        room.assignedUnitId,
        "dirty",
      );
    revalidatePath(`/reservations/${bookingId}`);
  },
);

/** The room a form is about, of a booking in the property the permission was checked for. */
const roomNamed = async (ctx: ActorCtx, fd: FormData): Promise<WhichRoom> => ({
  bookingId: await assertBookingInProperty(ctx, fd),
  bookingRoomId: String(fd.get("bookingRoomId")),
});

/** What a form says after it was sent: a sentence, good or bad. */
export interface StayAnswer {
  ok?: boolean;
  error?: string;
  /** What the channel answered, when it was told. */
  said?: string;
}

const aboutRoom = {
  scope: "property" as const,
  resolveScope: (_p: StayAnswer, fd: FormData) => bookingScope.resolveScope(fd),
  subject: (_p: StayAnswer, fd: FormData) => ({
    kind: "booking_room",
    id: String(fd.get("bookingRoomId")),
  }),
};

/**
 * The guest never came (spec 08 §8.10): the nights go back on sale, and they are charged the fee the
 * form shows, which starts from the property's policy. The channel is told in the same go when the
 * box for it is ticked and nobody of the booking is left (spec 05 BK-13).
 */
export const noShowAction = withPermission<[StayAnswer, FormData], StayAnswer>(
  "booking:check_in_out",
  {
    ...aboutRoom,
    auditInput: (_p, fd) => ({
      state: "no_show",
      fee: fd.get("fee"),
      told: fd.get("tell") === "on",
    }),
  },
  async (ctx, _prev, fd) => {
    const which = await roomNamed(ctx, fd);
    const deps = await engineDeps();
    // null where the channel collects the price: the nights are free again, nothing is charged
    const terms = await noShowToday(deps, ctx.tx, ctx.orgId, which);
    const currency = await bookingCurrency(ctx, which.bookingId);
    const feeMinor = feeFrom(fd, currency, terms);
    if (feeMinor === null)
      return {
        error: terms
          ? await feeProblem(ctx, currency, terms.mostMinor)
          : await absenceProblem(ctx, "unknown_stay"),
      };
    const by = moneyActor(ctx);
    const done = await markNoShow(deps, ctx.tx, ctx.orgId, { ...which, feeMinor, by });
    if (!done.ok) return { error: await absenceProblem(ctx, done.problem) };
    const channel =
      done.over && fd.get("tell") === "on"
        ? await channelTeller(ctx, which.bookingId, {
            kind: "no_show",
            waivedFees: await feeWaived(ctx, which.bookingId, fd.get("waive") === "on"),
          })
        : null;
    return outside(async (run) => {
      await done.finish(run);
      const said = channel && ("tell" in channel ? await channel.tell(run) : channel.error);
      revalidatePath(`/reservations/${which.bookingId}`);
      return { ok: true, ...(said ? { said } : {}) };
    });
  },
);

/** They came after all (spec 08 §8.10): the room is expected again, with all that hangs on it. */
export const cameAfterAllAction = withPermission<[StayAnswer, FormData], StayAnswer>(
  "booking:check_in_out",
  { ...aboutRoom, auditInput: () => ({ state: "expected" }) },
  async (ctx, _prev, fd) => {
    const which = await roomNamed(ctx, fd);
    const by = moneyActor(ctx);
    const done = await takeBackNoShow(await engineDeps(), ctx.tx, ctx.orgId, { ...which, by });
    if (!done.ok) return { error: await absenceProblem(ctx, done.problem) };
    revalidatePath(`/reservations/${which.bookingId}`);
    return { ok: true };
  },
);

/** Somebody else was faster, or the page is an old one: what stands against it now, in words. */
const absenceProblem = async (ctx: ActorCtx, problem: NoShowProblem): Promise<string> =>
  (await getTranslations({ locale: ctx.locale, namespace: "reservations.absence" }))(
    `problem.${problem}`,
  );

/** The fee as typed, the policy's when the box was not shown, null when it cannot be one. */
function feeFrom(fd: FormData, currency: string, terms: StayEnding | null): number | null {
  const text = fd.get("fee");
  if (typeof text !== "string") return terms?.feeMinor ?? 0;
  const typed = text.trim() ? parseAmount(text, currency) : 0;
  return typed === null || typed > (terms?.mostMinor ?? 0) ? null : typed;
}

const feeProblem = async (ctx: ActorCtx, currency: string, mostMinor: number): Promise<string> => {
  const t = await getTranslations({ locale: ctx.locale, namespace: "reservations.errors" });
  return t("fee", { most: exactMoney(mostMinor, currency, ctx.locale) });
};

// ---- folios (spec 08 §8.9) --------------------------------------------------------------

export const addChargeAction = withPermission<[FormData], void>(
  "charge:create",
  { ...bookingScope, subject: (fd) => ({ kind: "folio", id: String(fd.get("folioId")) }) },
  async (ctx, fd) => {
    const bookingId = await assertBookingInProperty(ctx, fd);
    const amount = parseAmount(
      String(fd.get("amount") ?? ""),
      await bookingCurrency(ctx, bookingId),
    );
    if (amount === null) {
      const t = await getTranslations({ locale: ctx.locale, namespace: "reservations.errors" });
      throw new HttpProblem(422, "invalid", t("amount"));
    }
    await new DrizzleBillingRepository(ctx.tx, ctx.orgId).addLine(
      String(fd.get("folioId")),
      {
        kind: String(fd.get("kind") || "extra") as never,
        description: String(fd.get("description")),
        date: String(fd.get("date")),
        amountMinor: amount,
      },
      ctx.userId,
    );
    revalidatePath(`/reservations/${String(fd.get("bookingId"))}`);
  },
);

export const issueInvoiceAction = withPermission<[FormData], void>(
  "invoice:issue",
  { ...bookingScope, subject: (fd) => ({ kind: "folio", id: String(fd.get("folioId")) }) },
  async (ctx, fd) => {
    await assertBookingInProperty(ctx, fd);
    const c = await container();
    await new DrizzleBillingRepository(ctx.tx, ctx.orgId).issueInvoice(String(fd.get("folioId")), {
      year: Number(c.clock.today("UTC").toString().slice(0, 4)),
      issuedBy: ctx.userId,
      kind: String(fd.get("kind") || "invoice") as never,
    });
    revalidatePath(`/reservations/${String(fd.get("bookingId"))}`);
  },
);

export const splitFolioAction = withPermission<[FormData], void>(
  "folio:update",
  { ...bookingScope, subject: (fd) => ({ kind: "booking", id: String(fd.get("bookingId")) }) },
  async (ctx, fd) => {
    await assertBookingInProperty(ctx, fd);
    const billing = new DrizzleBillingRepository(ctx.tx, ctx.orgId);
    const id = await billing.splitFolio(
      String(fd.get("bookingId")),
      String(fd.get("label") || "Split"),
    );
    for (const lineId of fd.getAll("lineId").map(String)) await billing.transferLine(lineId, id);
    revalidatePath(`/reservations/${String(fd.get("bookingId"))}`);
  },
);

// ---- mapping resolution queue (spec 08 §8.5) ----------------------------------------------

export const loadUnmappedQueue = withPermission<
  [],
  Awaited<ReturnType<DrizzleReservationRepository["unmappedQueue"]>>
>("booking:read", { scope: "organization", audit: false }, async (ctx) => {
  const c = await container();
  return reservations(ctx, c).unmappedQueue();
});

export const resolveUnmappedAction = withPermission<[FormData], void>(
  "booking:resolve_unmapped",
  { ...bookingScope, subject: (fd) => ({ kind: "booking", id: String(fd.get("bookingId")) }) },
  async (ctx, fd) => {
    await assertBookingInProperty(ctx, fd);
    const c = await container();
    const bookingId = String(fd.get("bookingId"));
    // the room and rate the host picked in the list ("roomTypeId|ratePlanId"), else the top suggestion
    const [pickedRoom, pickedRate] = String(fd.get("pick") ?? "").split("|");
    const roomTypeId = pickedRoom || String(fd.get("roomTypeId"));
    const ratePlanId = (pickedRoom && pickedRate) || String(fd.get("ratePlanId"));
    await reservations(ctx, c).resolveMapping(bookingId, roomTypeId, ratePlanId, ctx.userId);
    const d = (await reservations(ctx, c).detail(bookingId))!;
    await recomputeAvailability(
      ctx.tx,
      ctx.orgId,
      roomTypeId,
      d.arrivalDate,
      d.departureDate,
      Date.now(),
      "unmapped_resolved",
    );
    await replanAround(c, ctx.tx, ctx.orgId, [d.propertyId]);
    revalidatePath("/reservations/unmapped");
  },
);

// ---- staff bookings and direct changes: one booking path (spec 08 §8.11) --------------------

const staffSchema = z.object({
  propertyId: z.string(),
  roomTypeId: z.string(),
  ratePlanId: z.string(),
  arrivalDate: z.string(),
  departureDate: z.string(),
  adults: z.coerce.number().int().min(1),
  children: z.coerce.number().int().min(0).default(0),
  /** One box on the form; split server-side (core `splitFullName`). */
  fullName: z.string().optional(),
  name: z.string().optional(),
  surname: z.string().optional(),
  guestId: z.string().optional(),
  despite: z.string().optional(),
  email: z.string().optional(),
  phone: z.string().optional(),
  language: z.string().optional(),
  /** A total typed over the rate plan's price, in major units ("375.00"). */
  total: z.string().optional(),
  /** `plan` follows the payment plan; card, cash and transfer are money already received. */
  payment: z.enum(["plan", "later", "card", "cash", "bank_transfer"]).default("later"),
  /** What was received, in major units, when it is not the whole price. */
  received: z.string().optional(),
  expectedAt: z
    .string()
    .refine((v) => v.trim() === "" || timeOfDay(v) !== null)
    .optional(),
  askedFor: z.string().optional(),
  note: z.string().optional(),
  source: z.enum(["staff", "phone", "walk_in", "direct"]).default("staff"),
});

export interface StaffBookingState {
  error?: string;
  bookingId?: string;
  reasons?: string[];
  /** A guest who is not wanted back, and why: the form asks once more (GST-5). */
  unwanted?: Unwanted;
  /** Per field, in the host's language, for the field's own error line. */
  fieldErrors?: Partial<Record<string, string>>;
}

export interface StaffQuote {
  ok: boolean;
  reasons: string[];
  currency: string;
  nights: number;
  totalMinor: number;
  nightly: Array<{ date: string; amountMinor: number }>;
  /** The longest minimum stay that applies on arrival, when one does. */
  minStay: number | null;
  /** What the payment plan that covers the stay asks for (spec 10 §10.4c); null without one. */
  plan: StaffPlan | null;
}

export const quoteStaffBookingAction = withPermission<
  [
    {
      propertyId: string;
      roomTypeId: string;
      ratePlanId: string;
      arrivalDate: string;
      departureDate: string;
      totalMinor?: number;
    },
  ],
  StaffQuote
>(
  "booking:create",
  {
    scope: "property",
    resolveScope: (i) => ({ kind: "property", id: i.propertyId }),
    audit: false,
  },
  async (ctx, i) => {
    const { check, currency, minStay } = await staffCheck(ctx, i);
    const nightly =
      i.totalMinor !== undefined && check.ok
        ? spreadTotal(check.nightly, i.totalMinor)
        : check.nightly;
    const totalMinor = Object.values(nightly).reduce((a, b) => a + b, 0);
    return {
      ok: check.ok,
      reasons: await sellReasonWords(ctx, check.reasons),
      currency,
      nights: Object.keys(nightly).length,
      totalMinor,
      nightly: Object.entries(nightly)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, amountMinor]) => ({ date, amountMinor })),
      minStay,
      plan: check.ok ? await staffPlan(ctx, { ...i, totalMinor, currency }) : null,
    };
  },
);

export const createStaffBookingAction = withPermission<
  [StaffBookingState, FormData],
  StaffBookingState
>(
  "booking:create",
  {
    scope: "property",
    resolveScope: (_p, fd) => ({ kind: "property", id: String(fd.get("propertyId")) }),
    subject: () => ({ kind: "booking", id: "new" }),
    redact: ["email", "phone", "fullName", "name", "surname", "askedFor", "note"],
  },
  async (ctx, _prev, fd) => {
    const t = await getTranslations({ locale: ctx.locale, namespace: "reservations.errors" });
    const p = staffSchema.safeParse(Object.fromEntries(fd.entries()));
    if (!p.success) {
      // never "adults: Number must be greater than or equal to 1": say it per field, in words
      const fieldErrors: Record<string, string> = {};
      for (const i of p.error.issues) {
        const field = String(i.path[0] ?? "");
        fieldErrors[field] ??= t.has(`fields.${field}`) ? t(`fields.${field}`) : t("fields.other");
      }
      return { error: t("checkFields"), fieldErrors };
    }
    const input = p.data;
    if (input.arrivalDate >= input.departureDate)
      return { error: t("checkFields"), fieldErrors: { departureDate: t("fields.departureDate") } };
    const who = input.fullName
      ? splitFullName(input.fullName)
      : input.name && input.surname
        ? { name: input.name, surname: input.surname }
        : null;
    if (!who) return { error: t("checkFields"), fieldErrors: { fullName: t("fields.fullName") } };
    const [prop] = await rawRows<{ currency: string }>(
      ctx.tx,
      sql`select currency from property where id = ${input.propertyId}`,
    );
    const amountOf = (text: string | undefined) =>
      text?.trim() ? parseAmount(text, prop?.currency ?? "EUR") : undefined;
    const totalMinor = amountOf(input.total);
    if (totalMinor === null)
      return { error: t("checkFields"), fieldErrors: { total: t("fields.total") } };
    const receivedMinor = amountOf(input.received);
    if (receivedMinor === null || receivedMinor === 0)
      return { error: t("checkFields"), fieldErrors: { received: t("amount") } };
    const r = await createStaffBooking(ctx, {
      ...input,
      guest: who,
      totalMinor: totalMinor ?? null,
      receivedMinor: receivedMinor ?? null,
    });
    if (!r.ok && r.unwanted) return { error: t("notWanted"), unwanted: r.unwanted };
    if (!r.ok)
      return r.reasons.length > 0
        ? { error: t("notAvailable"), reasons: await sellReasonWords(ctx, r.reasons) }
        : { error: t("notCreated") };
    const id = r.bookingId;
    revalidatePath("/reservations");
    return { bookingId: id };
  },
);

/**
 * "Start typing to find a returning guest": opens sealed names, so `booking:read_pii`, audited. The
 * log says that somebody looked, not for whom: it is never erased, and a guest may ask to be.
 */
export const findReturningGuestsAction = withPermission<[{ q: string }], ReturningGuest[]>(
  "booking:read_pii",
  {
    scope: "organization",
    subject: () => ({ kind: "guest", id: "search" }),
    auditInput: () => null,
  },
  async (ctx, { q }) => returningGuests(ctx, q, await guestLines(ctx.locale)),
);

/** The guest whose page somebody came from, to book for again (spec 08 §8.12). */
export const loadGuestToBook = withPermission<[string], ReturningGuest | null>(
  "booking:create",
  { scope: "organization", subject: (id) => ({ kind: "guest", id }), auditInput: () => null },
  async (ctx, id) => guestToBook(ctx, id, await guestLines(ctx.locale)),
);

/**
 * Change the dates of a direct booking (spec 08 §8.4 Modify): the nights it already holds count
 * as free for itself, new nights are priced from the rate plan, kept nights keep their price.
 * OTA bookings are modified at the OTA.
 */
export interface ChangeDatesState {
  ok?: boolean;
  error?: string;
  reasons?: string[];
}

export const changeDatesAction = withPermission<[ChangeDatesState, FormData], ChangeDatesState>(
  "booking:modify",
  {
    scope: "property",
    resolveScope: (_p, fd) => bookingScope.resolveScope(fd),
    subject: (_p, fd) => ({ kind: "booking", id: String(fd.get("bookingId")) }),
    auditInput: (_p, fd) => ({
      bookingId: fd.get("bookingId"),
      arrivalDate: fd.get("arrivalDate"),
      departureDate: fd.get("departureDate"),
    }),
  },
  async (ctx, _prev, fd) => {
    const t = await getTranslations({ locale: ctx.locale, namespace: "reservations.errors" });
    const bookingId = await assertBookingInProperty(ctx, fd);
    const c = await container();
    const d = (await reservations(ctx, c).detail(bookingId))!;
    if (!ownBooking(d.otaName)) return { error: t("channelBooking") };
    if (!choicesOf(d, c.clock.today(d.timezone).toString()).dates) return { error: t("stayOver") };
    const arrivalDate = String(fd.get("arrivalDate"));
    const departureDate = String(fd.get("departureDate"));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(arrivalDate) || !/^\d{4}-\d{2}-\d{2}$/.test(departureDate))
      return { error: t("fields.arrivalDate") };
    if (arrivalDate >= departureDate) return { error: t("fields.departureDate") };
    const room = d.rooms[0];
    if (!room?.roomTypeId || !room.ratePlanId) return { error: t("needsRoom") };
    await lockInventory(ctx.tx, [room.roomTypeId]);
    const check = checkSellable({
      arrivalDate,
      departureDate,
      rateCells: await new DrizzlePropertyRepository(ctx.tx, ctx.orgId).rateCells(
        room.ratePlanId,
        arrivalDate,
        departureDate,
      ),
      // the nights it already holds are free for itself
      availability: await freeNights(
        ctx.tx,
        room.roomTypeId,
        arrivalDate,
        departureDate,
        c.clock.now().toString(),
        { bookingId },
      ),
    });
    if (!check.ok)
      return { error: t("datesNotAvailable"), reasons: await sellReasonWords(ctx, check.reasons) };
    const kept = Object.fromEntries(
      room.days.filter((x) => x.date in check.nightly).map((x) => [x.date, Number(x.amountMinor)]),
    );
    const last = await new DrizzleBookingRepository(ctx.tx, ctx.orgId, c.crypto).lastRevision(
      bookingId,
    );
    await applyDirect(
      ctx,
      directBookingChange(last!.revision, {
        status: "modified",
        arrivalDate,
        departureDate,
        nightly: { ...check.nightly, ...kept },
        nowIso: c.clock.now().toString(),
        sequence: last!.count + 1,
      }),
    );
    revalidatePath(`/reservations/${bookingId}`);
    return { ok: true };
  },
);

/**
 * OTA bookings are modified at the OTA (spec 08 §8.4); direct ones cancel here with the fee the form
 * shows, which starts from the property's policy.
 */
export const cancelDirectBookingAction = withPermission<[StayAnswer, FormData], StayAnswer>(
  "booking:cancel",
  {
    scope: "property",
    resolveScope: (_p, fd) => bookingScope.resolveScope(fd),
    subject: (_p, fd) => ({ kind: "booking", id: String(fd.get("bookingId")) }),
    auditInput: (_p, fd) => ({ fee: fd.get("fee") }),
  },
  async (ctx, _prev, fd) => {
    const bookingId = await assertBookingInProperty(ctx, fd);
    const c = await container();
    const d = (await reservations(ctx, c).detail(bookingId))!;
    const terms = (await cancellationToday(c, ctx.tx, ctx.orgId, bookingId))!;
    const feeMinor = feeFrom(fd, d.currency, terms);
    if (feeMinor === null) return { error: await feeProblem(ctx, d.currency, terms.mostMinor) };
    const cancelled = await cancelDirectBooking(ctx, {
      bookingId,
      propertyId: d.propertyId,
      feeMinor,
    });
    return outside(async (run) => {
      await cancelled.finish(run);
      revalidatePath(`/reservations/${bookingId}`);
      return { ok: true };
    });
  },
);
