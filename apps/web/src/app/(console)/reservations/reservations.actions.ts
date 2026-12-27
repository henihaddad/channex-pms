"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { cancellationFee, Id, Money, splitFullName } from "@pms/core";
import {
  DrizzleBillingRepository,
  DrizzleBookingEngineRepository,
  DrizzleMessagingRepository,
  DrizzleOperationsRepository,
  DrizzleReservationRepository,
  type FolioView,
  type ListPill,
  rawRows,
  type ReservationDetail,
  type ReservationFilters,
  type ReservationRow,
  sql,
  type TaskRow,
} from "@pms/db";
import {
  issueCredential,
  priceStaffStay,
  recomputeAvailability,
  takesPayments,
  type StaffPrice,
  type StaffStay,
} from "@pms/jobs";
import { exactMoney } from "@/lib/format";
import { feeLabel, planRows, priceRows, vatNote, type PriceRow } from "@/lib/stay-price";
import { withPermission, type ActorCtx } from "@/server/with-permission";
import { portfolioToday } from "@/server/portfolio-day";
import { cancelDirectBooking, createStaffBooking } from "@/server/reservations";
import { assignWaiting, replanProperty, roomChoices, type RoomChoice } from "@/server/rooms";
import { sellReasonWords } from "@/server/stays";
import { container } from "@/server/container";
import { HttpProblem } from "@/server/errors";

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

/** "375", "375.5", "375,50" in the currency's own decimals → minor units, exactly; null if not an amount. */
function parseAmount(text: string, currency: string): number | null {
  const clean = text.trim().replace(/\s/g, "").replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(clean)) return null;
  try {
    return Money.parse(clean, currency).minor;
  } catch {
    return null;
  }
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
  units: Awaited<ReturnType<DrizzleOperationsRepository["unitIds"]>>;
  /** The property-local date. */
  today: string;
}

export const loadReservation = withPermission<[string], ReservationView>(
  "booking:read",
  { scope: "organization", audit: false },
  async (ctx, id) => {
    const c = await container();
    const detail = await reservations(ctx, c).detail(id);
    if (!detail) throw new HttpProblem(404, "not_found", "Reservation not found");
    const ops = new DrizzleOperationsRepository(ctx.tx, ctx.orgId);
    return {
      detail,
      tasks: await ops.tasksForBooking(id),
      credentials: await ops.activeCredentials(id),
      folios: await new DrizzleBillingRepository(ctx.tx, ctx.orgId).foliosForBooking(id),
      notes: await ops.notesFor("booking", id),
      units: await ops.unitIds(detail.propertyId),
      today: c.clock.today(detail.timezone).toString(),
    };
  },
);

/** Guest PII: permission-checked and audited per view (spec 08 §8.2). */
export const revealGuestPii = withPermission<
  [{ bookingId: string; guestId: string }],
  { name: string; surname: string; email: string | null; phone: string | null } | null
>(
  "booking:read_pii",
  { scope: "organization", subject: (i) => ({ kind: "guest", id: i.guestId }) },
  async (ctx, { guestId }) => {
    const c = await container();
    return reservations(ctx, c).guestPii(guestId);
  },
);

export interface BookingConversation {
  threadId: string;
  propertyId: string;
  channel: string;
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

export const addNoteAction = withPermission<[FormData], void>(
  "note:create",
  {
    scope: "organization",
    subject: (fd) => ({ kind: "booking", id: String(fd.get("bookingId")) }),
  },
  async (ctx, fd) => {
    await new DrizzleOperationsRepository(ctx.tx, ctx.orgId).addNote({
      subjectType: "booking",
      subjectId: String(fd.get("bookingId")),
      body: String(fd.get("body")),
      authorId: ctx.userId,
      pinned: fd.get("pinned") === "on",
    });
    revalidatePath(`/reservations/${String(fd.get("bookingId"))}`);
  },
);

/** A room for every room of this booking that waits for one. */
export const autoAssignAction = withPermission<[FormData], void>(
  "booking:assign_unit",
  { ...bookingScope, subject: (fd) => ({ kind: "booking", id: String(fd.get("bookingId")) }) },
  async (ctx, fd) => {
    const bookingId = await assertBookingInProperty(ctx, fd);
    await assignWaiting(ctx, String(fd.get("propertyId")), bookingId);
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
    const r = await issueCredential(
      { db: c.db.db, clock: c.clock, crypto: c.crypto, lock: c.lock, log: ctx.log },
      ctx.tx,
      ctx.orgId,
      {
        propertyId: d.propertyId,
        bookingId,
        unitId,
        type: String(fd.get("type") || "door_code") as
          "door_code" | "lockbox" | "smart_lock" | "key_handover",
        timezone: d.timezone,
        arrivalDate: d.arrivalDate,
        departureDate: d.departureDate,
        issuedBy: ctx.userId,
      },
    );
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
    await assertBookingInProperty(ctx, fd);
    const c = await container();
    const state = String(fd.get("state")) as "checked_in" | "checked_out" | "no_show";
    const bookingId = String(fd.get("bookingId"));
    await reservations(ctx, c).setStayState(
      String(fd.get("bookingRoomId")),
      state,
      ctx.userId,
      String(fd.get("reason") || "") || undefined,
    );
    const d = (await reservations(ctx, c).detail(bookingId))!;
    const room = d.rooms.find((r) => r.id === String(fd.get("bookingRoomId")));
    const ops = new DrizzleOperationsRepository(ctx.tx, ctx.orgId);
    if (state === "checked_out" && room?.assignedUnitId)
      await ops.setUnitStatus(room.assignedUnitId, "dirty");
    if (state === "no_show") {
      const fee = cancellationFee(
        { type: "first_night" },
        {
          arrivalDate: d.arrivalDate,
          totalMinor: d.totalAmountMinor,
          firstNightMinor: room?.days[0]?.amountMinor ?? 0,
        },
        c.clock.today(d.timezone).toString(),
      );
      const billing = new DrizzleBillingRepository(ctx.tx, ctx.orgId);
      if (fee > 0)
        await billing.addLine(
          await billing.ensureFolio(bookingId),
          {
            kind: "no_show_fee",
            description: "No-show fee",
            date: d.arrivalDate,
            amountMinor: fee,
          },
          ctx.userId,
        );
      if (room?.roomTypeId)
        await recomputeAvailability(
          ctx.tx,
          ctx.orgId,
          d.propertyId,
          room.roomTypeId,
          room.checkinDate,
          room.checkoutDate,
          Date.now(),
          "no_show",
        );
    }
    revalidatePath(`/reservations/${bookingId}`);
  },
);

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

export const addPaymentAction = withPermission<[FormData], void>(
  "payment:capture",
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
    await new DrizzleBillingRepository(ctx.tx, ctx.orgId).addPayment(
      String(fd.get("folioId")),
      {
        method: String(fd.get("method") || "card") as never,
        amountMinor: amount,
        state: fd.get("hold") === "on" ? "held" : "captured",
      },
      ctx.userId,
    );
    revalidatePath(`/reservations/${String(fd.get("bookingId"))}`);
  },
);

/** Refunds and deposit settlement need step-up and a reason (spec 08 §8.9). */
export const settlePaymentAction = withPermission<[FormData], void>(
  "payment:refund",
  {
    ...bookingScope,
    stepUp: true,
    subject: (fd) => ({ kind: "payment", id: String(fd.get("paymentId")) }),
  },
  async (ctx, fd) => {
    await assertBookingInProperty(ctx, fd);
    const reason = String(fd.get("reason") || "").trim();
    if (!reason) {
      const t = await getTranslations({ locale: ctx.locale, namespace: "reservations.errors" });
      throw new HttpProblem(422, "reason_required", t("reason"));
    }
    await new DrizzleBillingRepository(ctx.tx, ctx.orgId).setPaymentState(
      String(fd.get("paymentId")),
      String(fd.get("state")) as never,
      reason,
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
    await reservations(ctx, c).resolveMapping(bookingId, roomTypeId, ratePlanId);
    const d = (await reservations(ctx, c).detail(bookingId))!;
    await recomputeAvailability(
      ctx.tx,
      ctx.orgId,
      d.propertyId,
      roomTypeId,
      d.arrivalDate,
      d.departureDate,
      Date.now(),
      "unmapped_resolved",
    );
    await replanProperty(ctx, d.propertyId);
    revalidatePath("/reservations/unmapped");
  },
);

// ---- staff bookings and direct changes: one booking path (spec 08 §8.11) --------------------

const flag = z
  .string()
  .optional()
  .transform((x) => x === "on");
const staffSchema = z.object({
  propertyId: z.string(),
  roomTypeId: z.string(),
  /** The room promised to the guest; empty means "choose later". */
  unitId: z
    .string()
    .optional()
    .transform((x) => x || undefined),
  ratePlanId: z.string(),
  arrivalDate: z.string(),
  departureDate: z.string(),
  adults: z.coerce.number().int().min(1).max(50),
  children: z.coerce.number().int().min(0).max(50).default(0),
  pets: z.coerce.number().int().min(0).max(20).default(0),
  /** One box on the form; split server-side (core `splitFullName`). */
  fullName: z.string().optional(),
  name: z.string().optional(),
  surname: z.string().optional(),
  email: z.union([z.literal(""), z.string().trim().email()]).optional(),
  phone: z.string().optional(),
  language: z.string().optional(),
  /** Everything the guest pays, agreed by hand, in major units ("375.00"). */
  total: z.string().optional(),
  /** Money already received at booking: recorded on the folio as a payment. */
  payment: z.enum(["later", "card", "cash", "bank_transfer"]).default("later"),
  /** The host saw which of their own rules the stay breaks. */
  allowBroken: flag,
  /** Mail the guest a link when an amount is due, and their confirmation now. */
  askGuest: flag,
  confirm: flag,
  note: z.string().optional(),
  source: z.enum(["staff", "phone", "walk_in", "direct"]).default("staff"),
});

export interface StaffBookingState {
  error?: string;
  bookingId?: string;
  reasons?: string[];
  /** Per field, in the host's language, for the field's own error line. */
  fieldErrors?: Partial<Record<string, string>>;
}

/** The stay the form describes, priced as the save will price it, in the host's words. */
export interface StaffQuote {
  currency: string;
  nights: number;
  /** Why it cannot be booked; empty when it can. */
  blocked: string[];
  /** The host's own rules it breaks, which they may set aside. */
  broken: string[];
  /** The longest minimum stay that applies on arrival, when one does. */
  minStay: number | null;
  crowded: { guests: number; sleeps: number } | null;
  /** Nights, discount, fees and taxes, as the guest sees them; empty without a price. */
  rows: PriceRow[];
  vatNote: string | null;
  /** Everything the guest pays; null when there is no price. */
  totalMinor: number | null;
  /** The price list's total, when another figure was typed. */
  listMinor: number | null;
  /** The least the total can be: the fees and taxes that are left on. */
  leastMinor: number;
  nightly: Array<{ date: string; amountMinor: number }>;
  /** What can be left off for this guest. */
  charges: Array<{ id: string; label: string; amountMinor: number; waived: boolean }>;
  /** What the rules ask for and when; what they leave is paid at the property. */
  plan: PriceRow[];
  /** Whether a guest can be sent a page to pay on. */
  online: boolean;
  /** Where the room type has several rooms: each one, and whether it is free throughout. */
  rooms: RoomChoice[];
}

export const quoteStaffBookingAction = withPermission<[StaffStay], StaffQuote>(
  "booking:create",
  {
    scope: "property",
    resolveScope: (i) => ({ kind: "property", id: i.propertyId }),
    audit: false,
  },
  async (ctx, i) => {
    const c = await container();
    const t = await getTranslations({ locale: ctx.locale, namespace: "stayPrice" });
    const p = await priceStaffStay(c, ctx.tx, ctx.orgId, i);
    const today = p.priced ? staffPlan(p) : null;
    return {
      currency: p.currency,
      nights: p.nights,
      blocked: await sellReasonWords(ctx, p.blocked),
      broken: await sellReasonWords(ctx, p.broken),
      minStay: p.minStay,
      crowded: p.crowded,
      rows: p.priced
        ? priceRows({ ...p.priced, currency: p.currency, nights: p.nights }, t, ctx.locale)
        : [],
      vatNote: p.priced ? vatNote({ ...p.priced, currency: p.currency }, t, ctx.locale) : null,
      totalMinor: p.priced?.totalMinor ?? null,
      listMinor: p.listMinor,
      leastMinor: p.leastMinor,
      nightly: Object.entries(p.calendar)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, amountMinor]) => ({ date, amountMinor })),
      charges: p.charges.map((x) => ({
        id: x.id,
        label: x.fee ? feeLabel(x.fee, p.currency, t, ctx.locale) : t("cityTax"),
        amountMinor: x.amountMinor,
        waived: x.waived,
      })),
      plan: today ? planRows(today, t, ctx.locale) : [],
      online: takesPayments(c.payments),
      rooms: await roomChoices(ctx, i),
    };
  },
);

/** The plan as the price words take it: due by today, later on its day, and the rest on site. */
function staffPlan(p: StaffPrice) {
  const due = p.plan.filter((x) => x.dueOn <= p.bookedOn);
  const later = p.plan.filter((x) => x.dueOn > p.bookedOn);
  const sum = (rows: ReadonlyArray<{ amountMinor: number }>) =>
    rows.reduce((n, x) => n + x.amountMinor, 0);
  return {
    dueNowMinor: sum(due),
    later,
    onSiteMinor: Math.max(0, (p.priced?.totalMinor ?? 0) - sum(p.plan)),
  };
}

export const createStaffBookingAction = withPermission<
  [StaffBookingState, FormData],
  StaffBookingState
>(
  "booking:create",
  {
    scope: "property",
    resolveScope: (_p, fd) => ({ kind: "property", id: String(fd.get("propertyId")) }),
    subject: () => ({ kind: "booking", id: "new" }),
    redact: ["email", "phone", "fullName", "name", "surname", "note"],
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
    const totalMinor = input.total?.trim()
      ? parseAmount(input.total, prop?.currency ?? "EUR")
      : null;
    if (input.total?.trim() && totalMinor === null)
      return { error: t("checkFields"), fieldErrors: { total: t("fields.total") } };
    const r = await createStaffBooking(ctx, {
      ...input,
      email: input.email || undefined,
      language: input.language || undefined,
      phone: input.phone || undefined,
      guest: who,
      totalMinor,
      waived: fd.getAll("waived").map(String),
    });
    if (!r.ok) {
      if (r.reasons.length > 0)
        return { error: t("notAvailable"), reasons: await sellReasonWords(ctx, r.reasons) };
      // no reason of the calendar's: the figure typed does not even cover the fees and taxes
      return totalMinor !== null && r.price && !r.price.priced
        ? {
            error: t("checkFields"),
            fieldErrors: {
              total: t("totalTooLow", {
                least: exactMoney(r.price.leastMinor, r.price.currency, ctx.locale),
              }),
            },
          }
        : { error: t("notCreated") };
    }
    revalidatePath("/reservations");
    return { bookingId: r.bookingId };
  },
);

export interface ReturningGuest {
  guestId: string;
  name: string;
  surname: string;
  email: string | null;
  phone: string | null;
  language: string | null;
  country: string | null;
  stays: number;
}

/** "Start typing to find a returning guest": opens sealed names, so `booking:read_pii`, audited. */
export const findReturningGuestsAction = withPermission<[{ q: string }], ReturningGuest[]>(
  "booking:read_pii",
  { scope: "organization", subject: () => ({ kind: "guest", id: "search" }) },
  async (ctx, { q }) => {
    const c = await container();
    return new DrizzleReservationRepository(ctx.tx, ctx.orgId, c.crypto).findGuests(q, 6);
  },
);

/** OTA bookings are modified at the OTA (spec 08 §8.4); direct ones cancel here with the policy fee, or without it. */
export const cancelDirectBookingAction = withPermission<[FormData], void>(
  "booking:cancel",
  { ...bookingScope, subject: (fd) => ({ kind: "booking", id: String(fd.get("bookingId")) }) },
  async (ctx, fd) => {
    const bookingId = await assertBookingInProperty(ctx, fd);
    await cancelDirectBooking(ctx, bookingId, String(fd.get("propertyId")), {
      waiveFee: fd.get("waiveFee") === "on",
    });
    revalidatePath(`/reservations/${bookingId}`);
  },
);
