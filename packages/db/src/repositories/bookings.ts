import { and, eq, inArray, sql } from "drizzle-orm";
import {
  asKeptToday,
  byText,
  diffProjection,
  guestKeys,
  Id,
  ofNobody,
  withGuest,
  withoutCard,
  withoutGuest,
  type Booker,
  type BookingProjection,
  type BookingRepository,
  type BookingRevisionPayload,
  type Crypto,
  type DomainEvent,
  ProjectionConflict,
  projectRevision,
  recognise,
  type RevisionDiff,
  type StoredRevision,
  type StoredRevisionRef,
  type GuestTold,
} from "@pms/core";
import { listingDayOf } from "../portfolio-day.js";
import * as s from "../schema/index.js";
import { chunks, rawRows, type Tx } from "../tenant.js";
import {
  conversationsFollow,
  openGuests,
  sealedGuest,
  wasForgotten,
  writeGuest,
  type OpenGuest,
} from "./guest-writing.js";
import { noteHereSince } from "./moves.js";
import { enqueueOutbox } from "./outbox.js";
import { ARRIVAL_HOUR, HOUR_ON_OLD_FORM, type GuestHome } from "./told.js";

/** The transaction that last wrote the row: enough to see that somebody else did since. */
const ROW_VERSION = sql<string>`${s.booking}.xmin::text`;

type Room = BookingProjection["rooms"][number];

/** What a channel said about a booking, and when it reached us. */
export interface Word {
  revision: BookingRevisionPayload;
  at: string;
}

/** Where a booking that came with many others is kept here. */
export interface TakenIn {
  bookingId: string;
  guestId: string;
  /** As the channel lists its rooms. */
  roomIds: string[];
}

/** What a revision says of a room. */
const roomRow = (room: Room) => ({
  roomTypeId: room.roomTypeId,
  ratePlanId: room.ratePlanId,
  checkinDate: room.checkinDate,
  checkoutDate: room.checkoutDate,
  occupancy: room.occupancy,
  guestNames: room.guests,
  amountMinor: Object.values(room.days).reduce((a, b) => a + b, 0),
});

/** A card as the channel masks it (BK-7). */
function cardRow(card: NonNullable<BookingRevisionPayload["guarantee"]>) {
  const vcc = card.virtualCard;
  return {
    // a card without a number is still a card on file; the empty string is not a masked number
    maskedNumber: card.maskedNumber || null,
    type: card.isVirtual || vcc ? "virtual_card" : "card",
    cardType: card.cardType || null,
    expiry: card.expiry || null,
    vccBalanceMinor: vcc?.balanceMinor ?? null,
    vccEffectiveFrom: vcc?.effectiveDate ?? null,
    vccEffectiveTo: vcc?.expirationDate ?? null,
  };
}

/**
 * Booking persistence for ingestion (spec 04 §4.4): one transaction writes the
 * immutable revision, upserts the projection, rewrites room nights, seals the
 * guest's PII and enqueues the outbox events. The guest stands in one place, sealed;
 * the revision, which never changes, names nobody (spec 13 PRIV-1).
 */
export class DrizzleBookingRepository implements BookingRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
    private readonly crypto: Crypto,
  ) {}

  async findRevision(rev: {
    systemId: string;
    revisionId: string;
  }): Promise<StoredRevisionRef | null> {
    const [r] = await rawRows<{
      id: string;
      channex_revision_id: string;
      booking_id: string;
      property_id: string;
      acked_at: string | null;
      received_at: string;
    }>(
      this.tx,
      sql`select r.id, r.channex_revision_id, r.booking_id, b.property_id, r.acked_at, r.received_at from booking_revision r join booking b on b.id = r.booking_id
        where r.system_id = ${rev.systemId} or r.channex_revision_id = ${rev.revisionId} limit 1`,
    );
    return r
      ? {
          revisionId: r.id,
          channexRevisionId: r.channex_revision_id,
          bookingId: r.booking_id,
          propertyId: r.property_id,
          ackedAt: r.acked_at ? new Date(r.acked_at).toISOString() : null,
          receivedAt: new Date(r.received_at).toISOString(),
        }
      : null;
  }

  async knownRevisions(revisionIds: readonly string[]): Promise<Set<string>> {
    if (revisionIds.length === 0) return new Set();
    const rows = await this.tx
      .select({ id: s.bookingRevision.channexRevisionId })
      .from(s.bookingRevision)
      .where(inArray(s.bookingRevision.channexRevisionId, [...revisionIds]));
    return new Set(rows.map((r) => r.id));
  }

  /** `forUpdate` keeps the booking ours until the transaction ends. */
  async loadProjection(
    channexBookingId: string,
    opts: { forUpdate?: boolean } = {},
  ): Promise<BookingProjection | null> {
    const query = this.tx
      .select({ b: s.booking, version: ROW_VERSION })
      .from(s.booking)
      .where(eq(s.booking.channexBookingId, channexBookingId))
      .limit(1);
    const [row] = await (opts.forUpdate ? query.for("update") : query);
    if (!row) return null;
    const b = row.b;
    const rooms = await this.tx
      .select()
      .from(s.bookingRoom)
      .where(eq(s.bookingRoom.bookingId, b.id))
      .orderBy(s.bookingRoom.id);
    const roomDays = await rawRows<{ booking_room_id: string; date: string; amount_minor: number }>(
      this.tx,
      sql`select booking_room_id, date::text, amount_minor from booking_room_day where booking_room_id in (select id from booking_room where booking_id = ${b.id})`,
    );
    const guestRow = b.guestId
      ? (await this.tx.select().from(s.guest).where(eq(s.guest.id, b.guestId)).limit(1))[0]
      : undefined;
    const [hour] = await rawRows<{ expected: string | null; channel: string | null }>(
      this.tx,
      sql`select ${ARRIVAL_HOUR} as expected,
            (select r.normalised->>'arrivalHour' from booking_revision r where r.booking_id = b.id and r.normalised ? 'arrivalHour'
              order by r.inserted_at desc, r.system_id desc limit 1) as channel
          from booking b where b.id = ${b.id}`,
    );
    return {
      bookingId: b.id,
      channexBookingId: b.channexBookingId,
      propertyId: b.propertyId,
      status: b.status as BookingProjection["status"],
      arrivalDate: b.arrivalDate,
      departureDate: b.departureDate,
      currency: b.currency,
      totalAmountMinor: b.totalAmountMinor,
      otaCommissionMinor: b.otaCommissionMinor,
      paymentCollect: b.paymentCollect as BookingProjection["paymentCollect"],
      paymentType: b.paymentType as BookingProjection["paymentType"],
      otaName: b.otaName ?? "",
      otaReservationCode: b.otaReservationCode ?? "",
      mappingState: b.mappingState as BookingProjection["mappingState"],
      rooms: rooms.map((r) => ({
        id: r.id,
        roomTypeId: r.roomTypeId,
        channelRoomTypeId: r.placement ? r.placement.channelRoomTypeId : r.roomTypeId,
        ratePlanId: r.ratePlanId,
        checkinDate: r.checkinDate,
        checkoutDate: r.checkoutDate,
        days: Object.fromEntries(
          roomDays
            .filter((d) => d.booking_room_id === r.id)
            .map((d) => [d.date, Number(d.amount_minor)]),
        ),
        occupancy: r.occupancy,
        guests: r.guestNames,
      })),
      customer: guestRow
        ? {
            name: await this.crypto.open(guestRow.nameEnc),
            surname: await this.crypto.open(guestRow.surnameEnc),
          }
        : { name: "", surname: "" },
      ...(hour?.expected ? { arrivalHour: hour.expected } : {}),
      ...(hour?.channel ? { channelArrivalHour: hour.channel } : {}),
      ...(b.wishesEnc
        ? { wishes: JSON.parse(await this.crypto.open(b.wishesEnc)) as string[] }
        : {}),
      lastInsertedAt: b.lastRevisionInsertedAt ?? "",
      lastSystemId: b.lastSystemId ?? "",
      lastRevisionId: b.lastRevisionId ?? "",
      version: row.version,
    };
  }

  async applyRevision(input: {
    revision: BookingRevisionPayload;
    projection: BookingProjection | null;
    diff: RevisionDiff | null;
    events: Array<Omit<DomainEvent, "id">>;
    now: string;
    bookedAt?: string;
  }): Promise<{ revisionId: string }> {
    const [existing] = await this.tx
      .select({ id: s.booking.id, guestId: s.booking.guestId })
      .from(s.booking)
      .where(eq(s.booking.channexBookingId, input.revision.bookingId))
      .limit(1);
    const bookingId = input.projection?.bookingId ?? existing?.id ?? Id.next();
    const guest = await this.whoBooked(bookingId, existing?.guestId ?? null, input);
    const rev = guest.forgotten ? ofNobody(input.revision) : input.revision;
    if (input.projection) {
      const p = guest.forgotten
        ? { ...input.projection, rooms: input.projection.rooms.map((r) => ({ ...r, guests: [] })) }
        : input.projection;
      const values = await this.bookingRow(rev, p, guest.id);
      // only what we read may be written over: a booking read as new must still be new
      const written =
        p.version === undefined
          ? await this.tx
              .insert(s.booking)
              .values({
                ...this.itself(bookingId, p),
                // one that reached us late was made on its own day, not on this one
                ...(input.bookedAt ? { createdAt: input.bookedAt } : {}),
                ...values,
              })
              .onConflictDoNothing({ target: s.booking.channexBookingId })
              .returning({ id: s.booking.id })
          : await this.tx
              .update(s.booking)
              .set({ ...values, updatedAt: sql`now()` })
              .where(
                and(
                  eq(s.booking.channexBookingId, p.channexBookingId),
                  sql`${ROW_VERSION} = ${p.version}`,
                ),
              )
              .returning({ id: s.booking.id });
      if (written.length === 0) throw new ProjectionConflict(rev.bookingId);
      if (existing && existing.guestId !== guest.id)
        await conversationsFollow(this.tx, [bookingId]);
      await this.writeRooms(bookingId, p);
      if (rev.guarantee) await this.saveCard(bookingId, rev.guarantee);
    }
    const row = await this.revisionRow(bookingId, rev, input.diff, input.now);
    await this.tx
      .insert(s.bookingRevision)
      .values({ ...row, appliedAt: input.projection ? input.now : null });
    for (const e of input.events) await enqueueOutbox(this.tx, e);
    return { revisionId: row.id };
  }

  /**
   * Bookings nobody here has heard of, all of them in a few statements: each with every word there
   * was on it, from the first to the last and each of them whole, as if they had come and been
   * acknowledged when they say. No event goes out: whoever calls this counts the nights and plans
   * the cleans. For a company that is made with its history (spec 12 §12.3b), where a round trip
   * for each row takes half a minute. Answers where each is kept, by the channel's own id.
   */
  async takeInNew(all: ReadonlyArray<readonly [Word, ...Word[]]>): Promise<Map<string, TakenIn>> {
    const kept = new Map<string, TakenIn>();
    const inOrder = [...all].sort((a, b) => byText(a[0].at, b[0].at));
    const guests: Array<typeof s.guest.$inferInsert> = [];
    const bookings: Array<typeof s.booking.$inferInsert> = [];
    const revisions: Array<typeof s.bookingRevision.$inferInsert> = [];
    const rooms: Array<typeof s.bookingRoom.$inferInsert> = [];
    const nights: Array<typeof s.bookingRoomDay.$inferInsert> = [];
    const cards: Array<typeof s.paymentInstrument.$inferInsert> = [];
    const met = await this.metBefore(inOrder.map(([first]) => first.revision));
    for (const words of inOrder) {
      const bookingId = Id.next();
      const [first] = words;
      const last = words.at(-1) ?? first;
      const guest = await met(first.revision, first.at);
      guests.push(guest);
      let before: BookingProjection | null = null;
      for (const { revision, at } of words) {
        const after = projectRevision(revision, bookingId, before);
        const diff = diffProjection(before, after);
        const row = await this.revisionRow(bookingId, revision, diff, at);
        revisions.push({ ...row, appliedAt: at, ackedAt: at });
        before = after;
      }
      const p = before!;
      bookings.push({
        ...this.itself(bookingId, p),
        ...(await this.bookingRow(last.revision, p, guest.id)),
        createdAt: first.at,
        updatedAt: last.at,
        ackedAt: last.at,
      });
      const roomIds: string[] = [];
      for (const room of p.rooms) {
        const id = Id.next();
        roomIds.push(id);
        rooms.push({ id, orgId: this.orgId, bookingId, ...roomRow(room) });
        nights.push(...this.nightRows(id, room, p));
      }
      kept.set(p.channexBookingId, { bookingId, guestId: guest.id, roomIds });
      const card = last.revision.guarantee;
      if (card) cards.push({ id: Id.next(), orgId: this.orgId, bookingId, ...cardRow(card) });
    }
    for (const some of chunks(guests)) await this.tx.insert(s.guest).values(some);
    for (const some of chunks(bookings)) await this.tx.insert(s.booking).values(some);
    for (const some of chunks(revisions)) await this.tx.insert(s.bookingRevision).values(some);
    for (const some of chunks(rooms)) await this.tx.insert(s.bookingRoom).values(some);
    for (const some of chunks(nights, 4_000)) await this.tx.insert(s.bookingRoomDay).values(some);
    for (const some of chunks(cards)) await this.tx.insert(s.paymentInstrument).values(some);
    return kept;
  }

  /** The guest row of each of many new bookings: whoever was here before, or among them, is known (GST-1). */
  private async metBefore(revisions: readonly BookingRevisionPayload[]) {
    const desk = { tx: this.tx, orgId: this.orgId, crypto: this.crypto };
    const known = new Map<string, OpenGuest[]>();
    const keysOf = (who: Booker): string[] => {
      const { email, phone } = guestKeys(this.crypto, this.orgId, who);
      return [email, phone].filter((key) => key !== null);
    };
    const meet = (guest: OpenGuest): void => {
      for (const key of keysOf(guest)) known.set(key, [...(known.get(key) ?? []), guest]);
    };
    const asked = JSON.stringify([...new Set(revisions.flatMap((r) => keysOf(r.customer)))]);
    const before = await openGuests(
      desk,
      sql`g.erased_at is null and g.id in (
        with asked as (select jsonb_array_elements_text(${asked}::jsonb) as key)
        select e.id from guest e join asked on asked.key = e.email_key union all select p.id from guest p join asked on asked.key = p.phone_key)`,
    );
    for (const guest of before) meet(guest);
    return async ({ customer: who, propertyId, otaName }: BookingRevisionPayload, at: string) => {
      const back = recognise(
        who,
        keysOf(who).flatMap((key) => known.get(key) ?? []),
      );
      const id = Id.next();
      const row = {
        id,
        orgId: this.orgId,
        propertyId,
        ...(await sealedGuest(desk, who, otaName)),
        country: who.country ?? back?.country ?? null,
        language: who.language ?? back?.language ?? null,
        sameAs: back?.person ?? null,
        createdAt: at,
      };
      const { country, language, emailLent, phoneLent } = row;
      const { name, surname, email = null, phone = null } = who;
      const person = back?.person ?? id;
      const said = { name, surname, email, phone, country, language, emailLent, phoneLent };
      meet({ id, person, ...said, erased: false, createdAt: at });
      return row;
    };
  }

  /** What never changes about a booking. */
  private itself(bookingId: string, p: BookingProjection) {
    return {
      id: bookingId,
      orgId: this.orgId,
      channexBookingId: p.channexBookingId,
      otaReservationCode: p.otaReservationCode,
      otaName: p.otaName,
    };
  }

  /** What its latest revision says of a booking. */
  private async bookingRow(
    rev: BookingRevisionPayload,
    p: BookingProjection,
    guestId: string | null,
  ) {
    return {
      propertyId: p.propertyId,
      status: p.status,
      arrivalDate: p.arrivalDate,
      departureDate: p.departureDate,
      currency: p.currency,
      totalAmountMinor: p.totalAmountMinor,
      otaCommissionMinor: p.otaCommissionMinor,
      paymentCollect: p.paymentCollect,
      paymentType: p.paymentType,
      guestId,
      arrivalHour: p.arrivalHour ?? null,
      // what a revision leaves out is not taken back: it stays as it was
      ...(await this.toldSealed(rev, rev.customer)),
      mappingState: p.mappingState,
      lastRevisionId: rev.revisionId,
      lastRevisionInsertedAt: p.lastInsertedAt,
      lastSystemId: p.lastSystemId,
    };
  }

  /** The word itself, that never changes and names nobody. */
  private async revisionRow(
    bookingId: string,
    rev: BookingRevisionPayload,
    diff: RevisionDiff | null,
    receivedAt: string,
  ) {
    return {
      id: Id.next(),
      orgId: this.orgId,
      bookingId,
      channexRevisionId: rev.revisionId,
      systemId: rev.systemId,
      revisionType: rev.status,
      rawSealed: await this.sealed(withoutCard(rev.raw)),
      normalised: withoutGuest(rev),
      diffFromPrevious: diff,
      insertedAt: rev.insertedAt,
      receivedAt,
    };
  }

  /** The nights of a room, slept where the booking is now. */
  private nightRows(bookingRoomId: string, room: Room, p: BookingProjection) {
    return Object.entries(room.days).map(([date, amountMinor]) => ({
      orgId: this.orgId,
      bookingRoomId,
      propertyId: p.propertyId,
      roomTypeId: room.roomTypeId,
      date,
      amountMinor,
      status: p.status === "cancelled" ? "cancelled" : "confirmed",
    }));
  }

  /** The guest row of a booking after this word on it. A word that came too late changes no guest. */
  private async whoBooked(
    bookingId: string,
    guestId: string | null,
    { revision, projection: p, now }: Parameters<BookingRepository["applyRevision"]>[0],
  ): Promise<{ id: string | null; forgotten: boolean }> {
    if (!p) return { id: guestId, forgotten: await wasForgotten(this.tx, guestId) };
    const isOver = async () =>
      p.status === "cancelled" ||
      p.departureDate <= (await listingDayOf(this.tx, p.propertyId, now));
    return writeGuest(
      { tx: this.tx, orgId: this.orgId, crypto: this.crypto },
      { id: bookingId, guestId, isOver },
      { customer: revision.customer, propertyId: p.propertyId, otaName: p.otaName },
    );
  }

  /** What the guest wrote when booking and where they live, for the columns that hold it. */
  private async toldSealed(
    { wishes }: GuestTold,
    { address, company }: GuestHome,
  ): Promise<{ wishesEnc?: string; addressEnc?: string }> {
    const seal = (v: unknown) => this.crypto.seal(JSON.stringify(v));
    return {
      ...(wishes ? { wishesEnc: await seal(wishes) } : {}),
      ...(address || company ? { addressEnc: await seal({ address, company }) } : {}),
    };
  }

  private async sealed(message: unknown): Promise<string | null> {
    return message === null ? null : this.crypto.seal(JSON.stringify(message));
  }

  /**
   * The latest word on a booking, whole again, and how many there were: what a change or a
   * cancellation made here continues. Who the guest is comes from the guest, not from the history.
   */
  async lastRevision(
    bookingId: string,
  ): Promise<{ revision: BookingRevisionPayload; count: number } | null> {
    const [last] = await rawRows<{
      normalised: StoredRevision;
      count: number;
      name: string;
      surname: string;
      email: string | null;
      phone: string | null;
      country: string | null;
      language: string | null;
      guests: Array<BookingRevisionPayload["rooms"][number]["guests"]> | null;
    }>(
      this.tx,
      sql`select r.normalised, (select count(*)::int from booking_revision x where x.booking_id = b.id) as count,
          g.name_enc as name, g.surname_enc as surname, g.email_enc as email, g.phone_enc as phone, g.country, g.language,
          (select jsonb_agg(br.guest_names order by br.id) from booking_room br where br.booking_id = b.id) as guests
        from booking b
        join booking_revision r on r.booking_id = b.id and r.channex_revision_id = b.last_revision_id::text
        join guest g on g.id = b.guest_id
        where b.id = ${bookingId}`,
    );
    if (!last) return null;
    const customer = {
      name: await this.crypto.open(last.name),
      surname: await this.crypto.open(last.surname),
      ...(last.email ? { email: await this.crypto.open(last.email) } : {}),
      ...(last.phone ? { phone: await this.crypto.open(last.phone) } : {}),
      ...(last.country ? { country: last.country } : {}),
      ...(last.language ? { language: last.language } : {}),
    };
    return {
      revision: withGuest(last.normalised, customer, last.guests ?? []),
      count: last.count,
    };
  }

  /**
   * Rows from before the history was kept without names, made like today's: at most `limit`, and how many they were.
   * What the guest had said stood only in there; the newest word on each booking moves to it.
   */
  async sealOldRevisions(limit: number): Promise<number> {
    const old = await rawRows<{
      id: string;
      booking: string;
      raw: unknown;
      normalised: StoredRevision;
    }>(
      this.tx,
      sql`select id, booking_id as booking, raw_payload as raw, normalised from booking_revision where raw_payload is not null
          order by id desc limit ${limit} for update skip locked`,
    );
    if (old.length === 0) return 0;
    const rows = [];
    const bookings = new Map<string, { hour?: string; wishes?: string; address?: string }>();
    for (const r of old) {
      const { normalised, message, told, home } = asKeptToday(r.normalised, r.raw);
      rows.push({ id: r.id, normalised, message: await this.sealed(message) });
      const { wishesEnc, addressEnc } = await this.toldSealed(told, home);
      const said = {
        ...(told.arrivalHour ? { hour: told.arrivalHour } : {}),
        ...(wishesEnc ? { wishes: wishesEnc } : {}),
        ...(addressEnc ? { address: addressEnc } : {}),
      };
      // the newest came first
      if (Object.keys(said).length > 0)
        bookings.set(r.booking, { ...said, ...bookings.get(r.booking) });
    }
    await this.tx.execute(sql`
      update booking_revision r set raw_payload = null, raw_sealed = x.message, normalised = x.normalised
      from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as x(id uuid, message text, normalised jsonb)
      where r.id = x.id`);
    if (bookings.size > 0)
      await this.tx.execute(sql`
        update booking b set arrival_hour = coalesce(b.arrival_hour, ${HOUR_ON_OLD_FORM}, x.hour),
          wishes_enc = coalesce(b.wishes_enc, x.wishes), address_enc = coalesce(b.address_enc, x.address)
        from jsonb_to_recordset(${JSON.stringify([...bookings].map(([id, said]) => ({ id, ...said })))}::jsonb) as x(id uuid, hour text, wishes text, address text)
        where b.id = x.id`);
    return old.length;
  }

  /**
   * The card as the channel masks it (BK-7). Every revision repeats it, so it is one row per card,
   * not one per revision, and what a virtual card still holds and until when follows the channel:
   * a virtual card nobody charged in time is money lost.
   */
  private async saveCard(
    bookingId: string,
    card: NonNullable<BookingRevisionPayload["guarantee"]>,
  ): Promise<void> {
    const { maskedNumber, ...values } = cardRow(card);
    const known = await this.tx
      .update(s.paymentInstrument)
      .set(values)
      .where(
        and(
          eq(s.paymentInstrument.bookingId, bookingId),
          sql`${s.paymentInstrument.maskedNumber} is not distinct from ${maskedNumber}`,
        ),
      )
      .returning({ id: s.paymentInstrument.id });
    if (known.length === 0)
      await this.tx.insert(s.paymentInstrument).values({
        id: Id.next(),
        orgId: this.orgId,
        bookingId,
        maskedNumber,
        ...values,
      });
  }

  /**
   * Rooms and nights as the projection has them. A room that was there keeps its row, and with it
   * its unit, its check-in, where a person put it and where the guest slept before that (BK-9); a
   * cancelled booking keeps its rows with status cancelled for reporting (BK-6).
   */
  private async writeRooms(bookingId: string, p: BookingProjection): Promise<void> {
    const kept = p.rooms.flatMap((r) => (r.id ? [r.id] : []));
    const gone = kept.length
      ? sql`and id not in (${sql.join(
          kept.map((id) => sql`${id}`),
          sql`, `,
        )})`
      : sql``;
    const slept = new Map(
      (
        await rawRows<{ night: string; propertyId: string; roomTypeId: string }>(
          this.tx,
          sql`select d.booking_room_id || ' ' || d.date::text as night, d.property_id as "propertyId", d.room_type_id as "roomTypeId"
            from booking_room br join booking_room_day d on d.booking_room_id = br.id where br.booking_id = ${bookingId} and d.date < br.here_since`,
        )
      ).map((n) => [n.night, { propertyId: n.propertyId, roomTypeId: n.roomTypeId }]),
    );
    await this.tx.execute(
      sql`delete from booking_room_day where booking_room_id in (select id from booking_room where booking_id = ${bookingId})`,
    );
    await this.tx.execute(sql`delete from booking_room where booking_id = ${bookingId} ${gone}`);
    for (const room of p.rooms) {
      const roomId = room.id ?? Id.next();
      const values = roomRow(room);
      if (room.id) {
        const elsewhere =
          room.channelRoomTypeId !== undefined && room.channelRoomTypeId !== room.roomTypeId;
        await this.tx
          .update(s.bookingRoom)
          .set({
            ...values,
            ...(elsewhere ? {} : { placement: null }),
            // another kind of room is another unit, and what was promised is off with it
            assignedUnitId: sql`case when ${s.bookingRoom.roomTypeId} is not distinct from ${room.roomTypeId}::uuid then ${s.bookingRoom.assignedUnitId} end`,
            roomLocked: sql`${s.bookingRoom.roomLocked} and ${s.bookingRoom.roomTypeId} is not distinct from ${room.roomTypeId}::uuid`,
          })
          .where(eq(s.bookingRoom.id, roomId));
        await this.freeUnitIfTaken(roomId);
      } else
        await this.tx
          .insert(s.bookingRoom)
          .values({ id: roomId, orgId: this.orgId, bookingId, ...values });
      const nights = this.nightRows(roomId, room, p);
      if (nights.length > 0)
        await this.tx
          .insert(s.bookingRoomDay)
          .values(nights.map((n) => ({ ...n, ...slept.get(`${roomId} ${n.date}`) })));
    }
    if (slept.size > 0) await noteHereSince(this.tx, bookingId);
  }

  /**
   * New dates can run into the next guest of the same room or into a block. The stay then waits
   * for a room again, where the calendar and the front desk show it, instead of two guests
   * holding one key. A guest already in the house stays put; the later one is the one to move.
   */
  private async freeUnitIfTaken(bookingRoomId: string): Promise<void> {
    await this.tx.execute(sql`
      update booking_room br set assigned_unit_id = null, room_locked = false
      where br.id = ${bookingRoomId} and br.assigned_unit_id is not null
        and not exists (select 1 from stay_state ss where ss.booking_room_id = br.id and ss.state = 'checked_in')
        and (exists (select 1 from booking_room o join booking ob on ob.id = o.booking_id
              where o.assigned_unit_id = br.assigned_unit_id and o.id <> br.id and ob.status <> 'cancelled'
                and o.checkin_date < br.checkout_date and br.checkin_date < o.checkout_date)
          or exists (select 1 from unit_block ub where ub.unit_id = br.assigned_unit_id and ub.cancelled_at is null
                and ub.date_from < br.checkout_date and br.checkin_date < ub.date_to))`);
  }

  async markAcked(channexRevisionIds: string[], at: string): Promise<void> {
    for (const id of channexRevisionIds) {
      await this.tx
        .update(s.bookingRevision)
        .set({ ackedAt: at })
        .where(eq(s.bookingRevision.channexRevisionId, id));
      await this.tx.execute(
        sql`update booking set acked_at = ${at} where id = (select booking_id from booking_revision where channex_revision_id = ${id})`,
      );
    }
  }

  async listUnacked(before: string): Promise<StoredRevisionRef[]> {
    const rows = await rawRows<{
      id: string;
      channex_revision_id: string;
      booking_id: string;
      property_id: string;
      received_at: string;
    }>(
      this.tx,
      sql`select r.id, r.channex_revision_id, r.booking_id, b.property_id, r.received_at from booking_revision r join booking b on b.id = r.booking_id where r.acked_at is null and r.received_at <= ${before} order by r.received_at`,
    );
    return rows.map((r) => ({
      revisionId: r.id,
      channexRevisionId: r.channex_revision_id,
      bookingId: r.booking_id,
      propertyId: r.property_id,
      ackedAt: null,
      receivedAt: new Date(r.received_at).toISOString(),
    }));
  }
}
