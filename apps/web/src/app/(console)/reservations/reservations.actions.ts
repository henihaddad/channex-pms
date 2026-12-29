"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import {
  credentialWindow,
  hasLeft,
  Id,
  openReports,
  splitFullName,
  timeOfDay,
  type OpenReports,
  type WayInState,
} from "@pms/core";
import {
  DrizzleAccessRepository,
  DrizzleBillingRepository,
  DrizzleBookingEngineRepository,
  DrizzleChannelReportRepository,
  DrizzleMessagingRepository,
  DrizzleOperationsRepository,
  DrizzleReservationRepository,
  type ChannelReport,
  type FolioView,
  type GuestHome,
  type ListPill,
  type NoteView,
  rawRows,
  type ReservationDetail,
  type ReservationFilters,
  type ReservationRow,
  type ShownCode,
  sql,
  type TaskRow,
} from "@pms/db";
import {
  askingAt,
  markNoShow,
  planAccess,
  priceStaffStay,
  recomputeAvailability,
  tellChannel,
  undoNoShow,
  type StaffPrice,
  type StaffStay,
} from "@pms/jobs";
import { parsePrice } from "@/components/calendar-price";
import type { SentFile } from "@/components/sent-files";
import { exactMoney } from "@/lib/format";
import {
  depositNote,
  feeLabel,
  planRows,
  priceRows,
  vatNote,
  type PriceRow,
} from "@/lib/stay-price";
import { bookingMoney, type BookingMoney } from "@/server/booking-money";
import { aboutBooking, assertBookingInProperty, bookingScope } from "@/server/booking-scope";
import { sentFiles } from "@/server/message-files";
import { rightsOf } from "@/server/rights";
import { withPermission, type ActorCtx } from "@/server/with-permission";
import { whereabouts, type Whereabouts } from "@/server/moves";
import { listingToday, portfolioToday } from "@/server/portfolio-day";
import { cancelDirectBooking, createStaffBooking, type Unwanted } from "@/server/reservations";
import {
  guestHere,
  guestToBook,
  returningGuests,
  type GuestHere,
  type ReturningGuest,
} from "@/server/guests";
import { assignWaiting, replanProperty, roomChoices, type RoomChoice } from "@/server/rooms";
import { sellReasonWords } from "@/server/stays";
import { container } from "@/server/container";
import { HttpProblem } from "@/server/errors";
import { guestLines } from "./guests/words";

/** For a form about one room of a booking. */
const aboutRoom = {
  ...bookingScope,
  subject: (fd: FormData) => ({ kind: "booking_room", id: String(fd.get("bookingRoomId")) }),
};
const reservations = (ctx: ActorCtx, c: Awaited<ReturnType<typeof container>>) =>
  new DrizzleReservationRepository(ctx.tx, ctx.orgId, c.crypto);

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
  /** How this guest gets in (spec 08 §8.4a); `over` once the last hour of the stay has passed. */
  wayIn: {
    state: WayInState;
    codes: ShownCode[];
    over: boolean;
    may: { read: boolean; change: boolean };
  };
  folios: FolioView[];
  money: BookingMoney;
  /** What the channel can be told about this booking now, and what it was told (spec 08 §8.4). */
  told: {
    open: OpenReports;
    reports: ChannelReport[];
    can: { absent: boolean; card: boolean; cancel: boolean };
  };
  notes: NoteView[];
  /** May write notes, and down when the guest comes. */
  mayNote: boolean;
  units: Awaited<ReturnType<DrizzleOperationsRepository["unitIds"]>>;
  /** Where the stay has been, whether it is still elsewhere than sold, and what it collides with. */
  whereabouts: Whereabouts;
  /** Who the guest is here, whether they are welcome, and what was written about them (GST-5). */
  guest: GuestHere | null;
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
    const folios = await new DrizzleBillingRepository(ctx.tx, ctx.orgId).foliosForBooking(id);
    const told = (await new DrizzleChannelReportRepository(ctx.tx, ctx.orgId).stay(id))!;
    const may = await rightsOf(ctx);
    const access = new DrizzleAccessRepository(ctx.tx, ctx.orgId, c.crypto);
    return {
      detail,
      tasks: await ops.tasksForBooking(id),
      wayIn: {
        state: await access.stateOf(id),
        codes: await access.ofStay(id),
        over: Date.parse(credentialWindow(detail).validTo) < c.clock.now().epochMilliseconds,
        may: { read: may("access_credential:read"), change: may("access_credential:issue") },
      },
      folios,
      money: await bookingMoney(ctx, detail, folios),
      told: {
        open: openReports(told, c.clock.now()),
        reports: told.reports,
        can: {
          absent: may("booking:check_in_out"),
          card: may("booking:modify"),
          cancel: may("booking:cancel"),
        },
      },
      notes: await ops.notesFor("booking", id),
      mayNote: may("note:create"),
      units: await ops.unitIds(detail.propertyId),
      whereabouts: await whereabouts(ctx, { bookingId: id, propertyId: detail.propertyId }),
      guest: detail.guest && (await guestHere(ctx, detail.guest.id)),
      today: c.clock.today(detail.timezone).toString(),
    };
  },
);

export type GuestContactDetails = NonNullable<
  Awaited<ReturnType<DrizzleReservationRepository["guestPii"]>>
> &
  GuestHome;

/** Guest PII: permission-checked and audited per view (spec 08 §8.2). */
export const revealGuestPii = withPermission<
  [{ bookingId: string; guestId: string }],
  GuestContactDetails | null
>(
  "booking:read_pii",
  { scope: "organization", subject: (i) => ({ kind: "guest", id: i.guestId }) },
  async (ctx, { bookingId, guestId }) => {
    const repo = reservations(ctx, await container());
    const guest = await repo.guestPii(guestId);
    // where they live they said for this stay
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
    /** Nobody of the team wrote it: it went out by itself. */
    automatic: boolean;
    body: string;
    files: SentFile[];
    sentAt: string;
  }>;
}

/** The booking's thread on its detail page (spec 08 §8.2 Messages): the last few messages, read under `message:read` and audited; it does not mark the thread read. A reply that waits is in the inbox. */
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
        .filter((m) => m.kind === "guest_message" && m.authorType !== "system" && hasLeft(m))
        .slice(-4)
        .map((m) => ({
          id: m.id,
          direction: m.direction === "inbound" ? "inbound" : "outbound",
          author: m.authorName,
          automatic: m.authorType === "automation",
          body: m.body,
          files: sentFiles(m.attachments),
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
  { cards?: ReservationDetail["instruments"]; password?: true }
>(
  "booking:read_payment_instrument",
  {
    scope: "organization",
    subject: (i) => ({ kind: "booking", id: i.bookingId }),
    passwordNeeded: { password: true },
  },
  async (ctx, { bookingId }) => {
    const c = await container();
    return { cards: (await reservations(ctx, c).detail(bookingId))?.instruments ?? [] };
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

/** A room for every room of this booking that waits for one. */
export const autoAssignAction = withPermission<[FormData], void>(
  "booking:assign_unit",
  aboutBooking,
  async (ctx, fd) => {
    const bookingId = await assertBookingInProperty(ctx, fd);
    await assignWaiting(ctx, String(fd.get("propertyId")), bookingId);
    revalidatePath(`/reservations/${bookingId}`);
  },
);

export const stayStateAction = withPermission<[FormData], void>(
  "booking:check_in_out",
  aboutRoom,
  async (ctx, fd) => {
    await assertBookingInProperty(ctx, fd);
    const c = await container();
    const state = String(fd.get("state")) as "checked_in" | "checked_out";
    const bookingId = String(fd.get("bookingId"));
    await reservations(ctx, c).setStayState(String(fd.get("bookingRoomId")), state, ctx.userId);
    const d = (await reservations(ctx, c).detail(bookingId))!;
    const room = d.rooms.find((r) => r.id === String(fd.get("bookingRoomId")));
    const ops = new DrizzleOperationsRepository(ctx.tx, ctx.orgId);
    if (state === "checked_out" && room?.assignedUnitId)
      await ops.roomIs(room.assignedUnitId, "dirty");
    revalidatePath(`/reservations/${bookingId}`);
  },
);

/** The guest never came: the policy's fee, and the nights left on sale again (spec 08 §8.4). */
export const noShowAction = withPermission<[FormData], void>(
  "booking:check_in_out",
  aboutRoom,
  async (ctx, fd) => {
    const bookingId = await assertBookingInProperty(ctx, fd);
    const waiveFee = fd.get("waiveFee") === "on";
    const c = await container();
    await markNoShow(c, ctx.tx, ctx.orgId, {
      bookingId,
      bookingRoomId: String(fd.get("bookingRoomId")),
      by: ctx.userId,
      waiveFee,
    });
    if (fd.get("tell") === "on")
      await tellChannel(c, ctx.tx, ctx.orgId, {
        bookingId,
        kind: "no_show",
        waivedFees: waiveFee,
        by: ctx.userId,
      });
    await replanProperty(ctx, String(fd.get("propertyId")));
    revalidatePath(`/reservations/${bookingId}`);
  },
);

/** They came after all. */
export const undoNoShowAction = withPermission<[FormData], void>(
  "booking:check_in_out",
  aboutRoom,
  async (ctx, fd) => {
    const bookingId = await assertBookingInProperty(ctx, fd);
    await undoNoShow(await container(), ctx.tx, ctx.orgId, {
      bookingId,
      bookingRoomId: String(fd.get("bookingRoomId")),
      by: ctx.userId,
    });
    await replanProperty(ctx, String(fd.get("propertyId")));
    revalidatePath(`/reservations/${bookingId}`);
  },
);

/** Tell the channel something about a booking: written down now, sent once this is saved. */
async function tell(
  ctx: ActorCtx,
  fd: FormData,
  kind: Parameters<typeof tellChannel>[3]["kind"],
): Promise<void> {
  const bookingId = await assertBookingInProperty(ctx, fd);
  await tellChannel(await container(), ctx.tx, ctx.orgId, {
    bookingId,
    kind,
    waivedFees: fd.get("waiveFee") === "on",
    by: ctx.userId,
  });
  revalidatePath(`/reservations/${bookingId}`);
}

export const tellNoShowAction = withPermission<[FormData], void>(
  "booking:check_in_out",
  aboutBooking,
  (ctx, fd) => tell(ctx, fd, "no_show"),
);
export const reportCardAction = withPermission<[FormData], void>(
  "booking:modify",
  aboutBooking,
  (ctx, fd) => tell(ctx, fd, "invalid_card"),
);
export const cancelForCardAction = withPermission<[FormData], void>(
  "booking:cancel",
  aboutBooking,
  (ctx, fd) => tell(ctx, fd, "cancel_invalid_card"),
);

// ---- folios (spec 08 §8.9) --------------------------------------------------------------

export const issueInvoiceAction = withPermission<[FormData], void>(
  "invoice:issue",
  { ...bookingScope, subject: (fd) => ({ kind: "folio", id: String(fd.get("folioId")) }) },
  async (ctx, fd) => {
    await assertBookingInProperty(ctx, fd);
    // numbers start again with the year, which begins when it begins at the listing
    const today = await listingToday(ctx, String(fd.get("propertyId")));
    await new DrizzleBillingRepository(ctx.tx, ctx.orgId).issueInvoice(String(fd.get("folioId")), {
      year: Number(today.slice(0, 4)),
      issuedBy: ctx.userId,
      kind: String(fd.get("kind") || "invoice") as never,
    });
    revalidatePath(`/reservations/${String(fd.get("bookingId"))}`);
  },
);

export const splitFolioAction = withPermission<[FormData], void>(
  "folio:update",
  aboutBooking,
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
  aboutBooking,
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
    await planAccess(c, ctx.tx, ctx.orgId, { propertyId: d.propertyId, bookingIds: [bookingId] });
    await recomputeAvailability(
      ctx.tx,
      ctx.orgId,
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
  /** The guest on file whom somebody picked, and the unwanted one they book for all the same. */
  guestId: z.string().uuid().optional(),
  despite: z.string().uuid().optional(),
  email: z.union([z.literal(""), z.string().trim().email()]).optional(),
  phone: z.string().optional(),
  language: z.string().optional(),
  /** Everything the guest pays, agreed by hand, in major units ("375.00"). */
  total: z.string().optional(),
  /** Money already received at booking: recorded on the folio as a payment. */
  payment: z.enum(["later", "card", "cash", "bank_transfer"]).default("later"),
  /** When they come, "HH:MM", and what they ask for, a wish per line. */
  expectedAt: z
    .string()
    .refine((v) => v.trim() === "" || timeOfDay(v) !== null)
    .optional(),
  askedFor: z.string().optional(),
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
  /** A guest who is not wanted back, and why: the form asks once more (GST-5). */
  unwanted?: Unwanted;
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
  /** The linked site whose guest has exactly these nights: this booking is taken to be theirs. */
  typesIn: string | null;
  /** The longest minimum stay that applies on arrival, when one does. */
  minStay: number | null;
  crowded: { guests: number; sleeps: number } | null;
  /** Nights, discount, fees and taxes, as the guest sees them; empty without a price. */
  rows: PriceRow[];
  vatNote: string | null;
  /** The damage deposit they leave as well, which is no part of the total. */
  depositNote: string | null;
  /** Everything the guest pays; null when there is no price. */
  totalMinor: number | null;
  /** The price list's total, when another figure was typed. */
  listMinor: number | null;
  /** The least the total can be: the fees and taxes that are left on. */
  leastMinor: number;
  nightly: Array<{ date: string; amountMinor: number }>;
  /** What can be left off for this guest. */
  charges: Array<{ id: string; label: string; amountMinor: number; waived: boolean }>;
  /** What the payment plan asks for and when; what it leaves is paid at the property. */
  plan: PriceRow[];
  /** Whether guests are written to here when a payment falls due (spec 10 §10.4c). */
  asks: boolean;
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
      typesIn: p.typesIn?.site ?? null,
      minStay: p.minStay,
      crowded: p.crowded,
      rows: p.priced
        ? priceRows({ ...p.priced, currency: p.currency, nights: p.nights }, t, ctx.locale)
        : [],
      vatNote: p.priced ? vatNote({ ...p.priced, currency: p.currency }, t, ctx.locale) : null,
      depositNote: depositNote(p.deposit, p.currency, t, ctx.locale),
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
      asks: (await askingAt(c, ctx.tx, ctx.orgId)).byItself,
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
    const totalMinor = input.total?.trim()
      ? parsePrice(input.total, prop?.currency ?? "EUR")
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
      if (r.unwanted) return { error: t("notWanted"), unwanted: r.unwanted };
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
  "booking:read_pii",
  { scope: "organization", subject: (id) => ({ kind: "guest", id }), auditInput: () => null },
  async (ctx, id) => guestToBook(ctx, id, await guestLines(ctx.locale)),
);

/** OTA bookings are modified at the OTA (spec 08 §8.4); direct ones cancel here with the policy fee, or without it. */
export const cancelDirectBookingAction = withPermission<[FormData], void>(
  "booking:cancel",
  aboutBooking,
  async (ctx, fd) => {
    const bookingId = await assertBookingInProperty(ctx, fd);
    await cancelDirectBooking(ctx, bookingId, String(fd.get("propertyId")), {
      waiveFee: fd.get("waiveFee") === "on",
      tell: fd.get("tell") === "on",
    });
    revalidatePath(`/reservations/${bookingId}`);
  },
);
