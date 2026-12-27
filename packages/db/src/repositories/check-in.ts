import {
  AUTHORITIES,
  Id,
  isCountry,
  ownEmail,
  parseCheckIn,
  parseEstablishment,
  parsePerson,
  PARTIES,
  type Authority,
  type CheckInSettings,
  type CheckInStay,
  type Crypto,
  type Establishment,
  type KnownGuest,
  type Party,
  type StayPerson,
} from "@pms/core";
import { and, eq, sql, type SQL } from "drizzle-orm";
import * as s from "../schema/index.js";
import { rawRows, type Tx } from "../tenant.js";
import { AGREED_TIME } from "./upsells.js";

export interface CheckInScope {
  /** What applies to every listing without a row of its own. */
  portfolio: CheckInSettings;
  own: ReadonlyMap<string, CheckInSettings>;
}

export interface SignedAgreement {
  id: string;
  signedAt: string;
  arrivalDate: string;
  departureDate: string;
  locale: string;
}

/** A stay with everything its check-in is worked out from. */
export interface CheckInRow {
  bookingId: string;
  propertyId: string;
  propertyTitle: string;
  propertyKind: string;
  reference: string | null;
  channel: string | null;
  status: "new" | "modified" | "cancelled";
  /** The day the booking was made. */
  bookedOn: string;
  totalMinor: number;
  currency: string;
  checkOutTime: string;
  rooms: number;
  /** Who collects the money, and how the last of it was paid to the host. */
  collect: "property" | "ota" | null;
  paidBy: string | null;
  guestName: string;
  guestLanguage: string | null;
  preferences: string | null;
  /** Since when nothing is missing. */
  completedAt: string | null;
  releasedAt: string | null;
  /** Since when nothing keeps the door code back. */
  codeFreeAt: string | null;
  /** When the guest was last written to with the link to the form, by whomever. */
  linkSentAt: string | null;
  forgottenAt: string | null;
  agreement: SignedAgreement | null;
  filing: { at: string; number: number | null; people: number; byName: string | null } | null;
  stay: CheckInStay;
}

/** Everything of a signed text, opened. */
export interface AgreementCopy extends SignedAgreement {
  bookingId: string;
  text: string;
  hash: string;
  signer: string;
  /** An SVG path in a box of 600 by 200; `null` when they only typed their name. */
  signature: string | null;
  ip: string | null;
  userAgent: string | null;
}

export interface NewAgreement {
  bookingId: string;
  locale: string;
  text: string;
  signer: string;
  signature: string | null;
  ip: string | null;
  userAgent: string | null;
  arrivalDate: string;
  departureDate: string;
  signedAt: string;
}

interface Raw {
  id: string;
  property_id: string;
  property_title: string;
  property_kind: string;
  timezone: string;
  country: string | null;
  arrival: string;
  departure: string;
  ota_name: string | null;
  status: "new" | "modified" | "cancelled";
  reference: string | null;
  booked_on: string;
  total: string | number;
  currency: string;
  collect: string | null;
  paid_by: string | null;
  check_in: string;
  check_out: string;
  rooms: number;
  booked: number;
  names: Array<{ name?: string; surname?: string }> | null;
  name_enc: string | null;
  surname_enc: string | null;
  email_enc: string | null;
  phone_enc: string | null;
  guest_country: string | null;
  language: string | null;
  arrival_time: string | null;
  arrival_unknown: boolean | null;
  coming: number | null;
  party: string | null;
  preferences: string | null;
  old_names: Array<{ name: string; surname: string }> | null;
  completed_at: string | null;
  released_at: string | null;
  free_at: string | null;
  link_sent_at: string | null;
  forgotten_at: string | null;
  came: boolean;
  people: Array<{ id: string; enc: string }> | null;
  agreement: SignedAgreement | null;
  filing: {
    at: string;
    number: number | null;
    people: number;
    byName: string | null;
    fingerprint: string;
  } | null;
}

const ISO = (column: SQL) =>
  sql`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

const uuids = (ids: readonly string[]): SQL =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

const fullName = (g: KnownGuest | undefined): string =>
  [g?.firstName, g?.surname].filter(Boolean).join(" ");

/**
 * Online check-in and guest registration (spec 10 §10.6a): what a listing asks, what the
 * guests answered, what they signed and what the authority has been told. Everything about a
 * guest is sealed; it is opened here and nowhere else.
 */
export class DrizzleCheckInRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
    private readonly crypto: Crypto,
  ) {}

  // ---- settings -------------------------------------------------------------------------

  async scope(): Promise<CheckInScope> {
    const rows = await this.tx.select().from(s.checkInSettings);
    const own = new Map<string, CheckInSettings>();
    let portfolio = parseCheckIn(null);
    for (const r of rows)
      if (r.propertyId === null) portfolio = parseCheckIn(r.settings);
      else own.set(r.propertyId, parseCheckIn(r.settings));
    return { portfolio, own };
  }

  async settingsFor(propertyId: string): Promise<CheckInSettings> {
    const { portfolio, own } = await this.scope();
    return own.get(propertyId) ?? portfolio;
  }

  async saveSettings(
    propertyId: string | null,
    settings: CheckInSettings,
    userId?: string,
  ): Promise<void> {
    const value = settings as unknown as Record<string, unknown>;
    await this.tx
      .insert(s.checkInSettings)
      .values({
        id: Id.next(),
        orgId: this.orgId,
        propertyId,
        settings: value,
        updatedBy: userId ?? null,
      })
      .onConflictDoUpdate({
        target: [s.checkInSettings.orgId, s.checkInSettings.propertyId],
        set: { settings: value, updatedBy: userId ?? null, updatedAt: sql`now()` },
      });
  }

  /** The listing follows the portfolio again. */
  async clearSettings(propertyId: string): Promise<void> {
    await this.tx.delete(s.checkInSettings).where(eq(s.checkInSettings.propertyId, propertyId));
  }

  async establishments(): Promise<ReadonlyMap<string, Establishment>> {
    const rows = await this.tx
      .select({
        propertyId: s.registrationEstablishment.propertyId,
        data: s.registrationEstablishment.data,
      })
      .from(s.registrationEstablishment);
    return new Map(rows.map((r) => [r.propertyId, parseEstablishment(r.data)]));
  }

  async saveEstablishment(propertyId: string, e: Establishment, userId?: string): Promise<void> {
    const data = e as unknown as Record<string, unknown>;
    await this.tx
      .insert(s.registrationEstablishment)
      .values({ propertyId, orgId: this.orgId, data, updatedBy: userId ?? null })
      .onConflictDoUpdate({
        target: s.registrationEstablishment.propertyId,
        set: { data, updatedBy: userId ?? null, updatedAt: sql`now()` },
      });
  }

  // ---- stays ----------------------------------------------------------------------------

  async stay(bookingId: string): Promise<CheckInRow | null> {
    const [r] = await this.rows(sql`b.id = ${bookingId}`);
    return r ?? null;
  }

  async stays(bookingIds: readonly string[]): Promise<CheckInRow[]> {
    if (bookingIds.length === 0) return [];
    return this.rows(sql`b.id in (${uuids(bookingIds)}) and b.status <> 'cancelled'`);
  }

  /** Stays that arrive between two days, both included, or are still there on the first. */
  async arriving(from: string, to: string): Promise<CheckInRow[]> {
    return this.rows(
      sql`b.status <> 'cancelled' and b.arrival_date <= ${to}::date and b.departure_date >= ${from}::date`,
    );
  }

  /** The next stay to come, of one listing or of any: what the host's previews are made with. */
  async nextArrival(today: string, propertyId: string | null): Promise<string | null> {
    const [next] = await rawRows<{ id: string }>(
      this.tx,
      sql`select b.id from booking b join property p on p.id = b.property_id
          where b.org_id = ${this.orgId} and p.archived_at is null and b.status <> 'cancelled'
            and b.arrival_date >= ${today}::date ${propertyId === null ? sql`` : sql`and b.property_id = ${propertyId}`}
          order by b.arrival_date, b.id limit 1`,
    );
    return next?.id ?? null;
  }

  /**
   * Stays an authority may have to hear of, by the day they arrive: not reported yet, reported
   * in the last days, or changed since they were.
   */
  async toReport(
    propertyIds: readonly string[],
    range: { from: string; to: string; filedSince: string },
  ): Promise<CheckInRow[]> {
    if (propertyIds.length === 0) return [];
    return this.rows(
      sql`b.status <> 'cancelled' and b.property_id in (${uuids(propertyIds)})
          and b.arrival_date between ${range.from}::date and ${range.to}::date
          and not exists (select 1 from registration_filing f where f.booking_id = b.id
            and f.filed_at < ${range.filedSince}::date and f.filed_at >= greatest(b.updated_at, case when pc.forgotten_at is null then pc.updated_at end))`,
    );
  }

  /** Stays that are not over and have an answer or a signature to look at again. */
  async begun(today: string): Promise<CheckInRow[]> {
    return this.rows(
      sql`b.status <> 'cancelled' and b.departure_date >= ${today}::date and pc.booking_id is not null`,
    );
  }

  /** Where the listings are, for the ones whose guests an authority hears of. */
  async places(): Promise<
    Array<{ id: string; title: string; country: string | null; timezone: string }>
  > {
    const rows = await rawRows<{
      id: string;
      title: string;
      country: string | null;
      timezone: string;
    }>(
      this.tx,
      sql`select id, title, upper(address->>'country') as country, timezone from property
          where org_id = ${this.orgId} and archived_at is null order by title, id`,
    );
    return rows.map((r) => ({ ...r, country: isCountry(r.country) ? r.country : null }));
  }

  private async rows(where: SQL): Promise<CheckInRow[]> {
    const rows = await rawRows<Raw>(
      this.tx,
      sql`select b.id, b.property_id, p.title as property_title, p.kind as property_kind, p.timezone,
            upper(p.address->>'country') as country,
            b.arrival_date::text as arrival, b.departure_date::text as departure, b.ota_name, b.status, b.ota_reservation_code as reference,
            coalesce((select min(r.inserted_at)::date from booking_revision r where r.booking_id = b.id), b.created_at::date)::text as booked_on,
            b.total_amount_minor as total, b.currency, b.payment_collect as collect,
            (select pay.method from payment pay join folio f on f.id = pay.folio_id
              where f.booking_id = b.id and pay.state = 'captured' order by pay.received_at desc limit 1) as paid_by,
            coalesce(${AGREED_TIME("early_check_in", sql`b.id`, sql`b.arrival_date`)}, pol.check_in_time, '15:00') as check_in,
            coalesce(${AGREED_TIME("late_check_out", sql`b.id`, sql`b.departure_date`)}, pol.check_out_time, '11:00') as check_out,
            rooms.n as rooms, rooms.booked, rooms.names,
            g.name_enc, g.surname_enc, g.email_enc, g.phone_enc, g.country as guest_country, g.language,
            pc.arrival_time, pc.arrival_unknown, pc.coming, pc.party, pc.preferences, pc.guests as old_names,
            ${ISO(sql`pc.completed_at`)} as completed_at, ${ISO(sql`pc.code_released_at`)} as released_at,
            ${ISO(sql`pc.code_free_at`)} as free_at, ${ISO(sql`pc.forgotten_at`)} as forgotten_at,
            ${ISO(sql`pc.link_sent_at`)} as link_sent_at,
            coalesce(rooms.came, false) as came,
            (select json_agg(json_build_object('id', sp.id, 'enc', sp.person_enc) order by sp.position, sp.id)
              from stay_person sp where sp.booking_id = b.id) as people,
            (select json_build_object('id', a.id, 'signedAt', ${ISO(sql`a.signed_at`)}, 'arrivalDate', a.arrival_date::text,
                'departureDate', a.departure_date::text, 'locale', a.locale)
              from stay_agreement a where a.booking_id = b.id order by a.signed_at desc limit 1) as agreement,
            (select json_build_object('at', ${ISO(sql`f.filed_at`)}, 'number', f.file_number, 'people', f.people,
                'fingerprint', f.fingerprint, 'byName', (select u.name from "user" u where u.id = f.filed_by))
              from registration_filing f where f.booking_id = b.id order by f.filed_at desc limit 1) as filing
          from booking b join property p on p.id = b.property_id
          left join guest g on g.id = b.guest_id
          left join pre_checkin pc on pc.booking_id = b.id
          left join lateral (select check_in_time, check_out_time from policy where property_id = p.id order by id limit 1) pol on true
          left join lateral (
            select count(*)::int as n,
              coalesce(sum(coalesce((br.occupancy->>'adults')::int, 0) + coalesce((br.occupancy->>'children')::int, 0)
                + coalesce((br.occupancy->>'infants')::int, 0)), 0)::int as booked,
              (select json_agg(x) from booking_room r2, jsonb_array_elements(r2.guest_names) x where r2.booking_id = b.id) as names,
              bool_or(ss.state in ('checked_in', 'checked_out')) as came
            from booking_room br left join stay_state ss on ss.booking_room_id = br.id where br.booking_id = b.id) rooms on true
          where b.org_id = ${this.orgId} and ${where}
          order by b.arrival_date, b.id`,
    );
    return Promise.all(rows.map((r) => this.open(r)));
  }

  private async open(r: Raw): Promise<CheckInRow> {
    const open = async (v: string | null): Promise<string | null> => {
      const text = v === null ? "" : (await this.crypto.open(v)).trim();
      return text === "" ? null : text;
    };
    const named = (r.names ?? [])
      .map((n) => ({ firstName: n.name?.trim() || null, surname: n.surname?.trim() || null }))
      .filter((n) => n.firstName !== null || n.surname !== null);
    const booker: KnownGuest = {
      firstName: (await open(r.name_enc)) ?? named[0]?.firstName ?? null,
      surname: (await open(r.surname_enc)) ?? named[0]?.surname ?? null,
      email: ownEmail(await open(r.email_enc)),
      phone: await open(r.phone_enc),
      residenceCountry: isCountry(r.guest_country) ? r.guest_country : null,
    };
    // what an older form wrote down: names only, whoever booked among them or not
    const older = (r.old_names ?? [])
      .map((n) => ({ firstName: n.name.trim() || null, surname: n.surname.trim() || null }))
      .filter((n) => n.firstName !== null || n.surname !== null);
    const same = (a: KnownGuest, b: KnownGuest): boolean =>
      fullName(a).toLowerCase() === fullName(b).toLowerCase();
    const others = [...older, ...named.slice(1)].filter((n) => !same(n, booker));
    const people = await Promise.all(
      (r.people ?? []).map(async (p) =>
        parsePerson(p.id, JSON.parse(await this.crypto.open(p.enc))),
      ),
    );
    const { filing } = r;
    return {
      bookingId: r.id,
      propertyId: r.property_id,
      propertyTitle: r.property_title,
      propertyKind: r.property_kind,
      reference: r.reference,
      channel: r.ota_name,
      status: r.status,
      bookedOn: r.booked_on,
      totalMinor: Number(r.total),
      currency: r.currency,
      checkOutTime: r.check_out,
      rooms: r.rooms,
      collect: r.collect === "ota" || r.collect === "property" ? r.collect : null,
      paidBy: r.paid_by,
      guestName: fullName(booker) || "—",
      guestLanguage: r.language,
      preferences: r.preferences,
      completedAt: r.completed_at,
      releasedAt: r.released_at,
      codeFreeAt: r.free_at,
      linkSentAt: r.link_sent_at,
      forgottenAt: r.forgotten_at,
      agreement: r.agreement,
      filing: filing && {
        at: filing.at,
        number: filing.number,
        people: filing.people,
        byName: filing.byName,
      },
      stay: {
        bookingId: r.id,
        channel: r.ota_name,
        country: isCountry(r.country) ? r.country : null,
        timezone: r.timezone,
        arrivalDate: r.arrival,
        departureDate: r.departure,
        checkInTime: r.check_in,
        booked: r.booked,
        known: [booker, ...others],
        arrivalTime: r.arrival_time,
        arrivalUnknown: r.arrival_unknown === true,
        coming: r.coming,
        party: PARTIES.includes(r.party as Party) ? (r.party as Party) : null,
        people,
        older,
        forgotten: r.forgotten_at !== null,
        // somebody checked them in at the door: nothing keeps them out any more
        released: r.released_at !== null || r.came,
        agreement: r.agreement,
        filed: filing && { fingerprint: filing.fingerprint },
      },
    };
  }

  // ---- answers --------------------------------------------------------------------------

  private async answer(
    bookingId: string,
    values: Partial<typeof s.preCheckin.$inferInsert>,
  ): Promise<void> {
    await this.tx
      .insert(s.preCheckin)
      .values({ bookingId, orgId: this.orgId, ...values })
      .onConflictDoUpdate({
        target: s.preCheckin.bookingId,
        set: { ...values, updatedAt: sql`now()` },
      });
  }

  async saveArrival(
    bookingId: string,
    a: { time: string | null; unknown: boolean; preferences?: string | null },
  ): Promise<void> {
    await this.answer(bookingId, {
      arrivalTime: a.time,
      arrivalUnknown: a.unknown,
      ...(a.preferences === undefined ? {} : { preferences: a.preferences }),
    });
  }

  async saveParty(bookingId: string, p: { coming?: number; party?: Party }): Promise<void> {
    await this.answer(bookingId, p);
  }

  /**
   * One guest's answers, under an id the form was given: sent twice, it is still one guest.
   * False when the id belongs to another stay.
   */
  async savePerson(
    bookingId: string,
    person: StayPerson,
    authority: Authority | null,
  ): Promise<boolean> {
    const { id, ...answers } = person;
    const sealed = await this.crypto.seal(JSON.stringify(answers));
    const rows = await rawRows<{ id: string }>(
      this.tx,
      sql`insert into stay_person (id, org_id, booking_id, position, person_enc)
          values (${id}, ${this.orgId}, ${bookingId},
            (select coalesce(max(position), 0) + 1 from stay_person where booking_id = ${bookingId}), ${sealed})
          on conflict (id) do update set person_enc = excluded.person_enc, updated_at = now()
          where stay_person.booking_id = excluded.booking_id
          returning id`,
    );
    if (rows.length === 0) return false;
    // names in plain text are not kept next to the sealed ones
    await this.answer(bookingId, { guests: [], authority });
    return true;
  }

  async removePerson(bookingId: string, id: string): Promise<void> {
    await this.tx
      .delete(s.stayPerson)
      .where(and(eq(s.stayPerson.bookingId, bookingId), eq(s.stayPerson.id, id)));
  }

  /** How far the check-in is: since when nothing is missing, and the code is free. */
  async progress(
    bookingId: string,
    p: { completedAt: string | null; codeFreeAt: string | null },
  ): Promise<void> {
    await this.answer(bookingId, p);
  }

  async release(bookingId: string, at: string | null, userId: string | null): Promise<void> {
    await this.answer(bookingId, { codeReleasedAt: at, codeReleasedBy: at ? userId : null });
  }

  // ---- agreements -----------------------------------------------------------------------

  async sign(a: NewAgreement): Promise<string> {
    const id = Id.next();
    const seal = async (v: string | null) => (v === null ? null : this.crypto.seal(v));
    await this.tx.insert(s.stayAgreement).values({
      id,
      orgId: this.orgId,
      bookingId: a.bookingId,
      locale: a.locale,
      textEnc: await this.crypto.seal(a.text),
      textHash: this.crypto.sha256Hex(a.text),
      signerEnc: await this.crypto.seal(a.signer),
      signatureEnc: await seal(a.signature),
      ipEnc: await seal(a.ip),
      userAgent: a.userAgent?.slice(0, 300) ?? null,
      arrivalDate: a.arrivalDate,
      departureDate: a.departureDate,
      signedAt: a.signedAt,
    });
    return id;
  }

  /** The last text a guest of this stay signed, as they read it. */
  async agreement(bookingId: string): Promise<AgreementCopy | null> {
    const [r] = await rawRows<{
      id: string;
      signed_at: string;
      arrival: string;
      departure: string;
      locale: string;
      text_enc: string;
      text_hash: string;
      signer_enc: string;
      signature_enc: string | null;
      ip_enc: string | null;
      user_agent: string | null;
    }>(
      this.tx,
      sql`select id, ${ISO(sql`signed_at`)} as signed_at, arrival_date::text as arrival, departure_date::text as departure,
            locale, text_enc, text_hash, signer_enc, signature_enc, ip_enc, user_agent
          from stay_agreement where booking_id = ${bookingId} order by signed_at desc limit 1`,
    );
    if (!r) return null;
    const open = async (v: string | null) => (v === null ? null : this.crypto.open(v));
    return {
      id: r.id,
      bookingId,
      signedAt: r.signed_at,
      arrivalDate: r.arrival,
      departureDate: r.departure,
      locale: r.locale,
      text: await this.crypto.open(r.text_enc),
      hash: r.text_hash,
      signer: await this.crypto.open(r.signer_enc),
      signature: await open(r.signature_enc),
      ip: await open(r.ip_enc),
      userAgent: r.user_agent,
    };
  }

  // ---- what the authority was told ------------------------------------------------------

  /** The highest number a file of these listings has been sent under. */
  async lastFileNumber(propertyIds: readonly string[]): Promise<number> {
    if (propertyIds.length === 0) return 0;
    const [r] = await rawRows<{ n: number | null }>(
      this.tx,
      sql`select max(file_number)::int as n from registration_filing where property_id in (${uuids(propertyIds)})`,
    );
    return r?.n ?? 0;
  }

  async file(f: {
    propertyId: string;
    bookingId: string;
    authority: Authority;
    number: number | null;
    people: number;
    fingerprint: string;
    at: string;
    userId: string | null;
  }): Promise<void> {
    const values = {
      fileNumber: f.number,
      people: f.people,
      fingerprint: f.fingerprint,
      filedAt: f.at,
      filedBy: f.userId,
    };
    await this.tx
      .insert(s.registrationFiling)
      .values({
        id: Id.next(),
        orgId: this.orgId,
        propertyId: f.propertyId,
        bookingId: f.bookingId,
        authority: f.authority,
        ...values,
      })
      .onConflictDoUpdate({
        target: [s.registrationFiling.bookingId, s.registrationFiling.authority],
        set: values,
      });
  }

  /** "I have not sent it after all." */
  async unfile(bookingId: string): Promise<boolean> {
    const rows = await this.tx
      .delete(s.registrationFiling)
      .where(eq(s.registrationFiling.bookingId, bookingId))
      .returning({ id: s.registrationFiling.id });
    return rows.length > 0;
  }

  // ---- keeping no longer than allowed ---------------------------------------------------

  /** Stays with answers about guests that may have to go: over, cancelled, or reported already. */
  async kept(today: string): Promise<
    Array<{
      bookingId: string;
      cancelled: boolean;
      authority: Authority | null;
      timezone: string;
      departureDate: string;
      filedAt: string | null;
    }>
  > {
    const rows = await rawRows<{
      id: string;
      cancelled: boolean;
      authority: string | null;
      timezone: string;
      departure: string;
      filed_at: string | null;
    }>(
      this.tx,
      sql`select b.id, b.status = 'cancelled' as cancelled, pc.authority, p.timezone, b.departure_date::text as departure,
            (select ${ISO(sql`max(f.filed_at)`)} from registration_filing f where f.booking_id = b.id) as filed_at
          from pre_checkin pc join booking b on b.id = pc.booking_id join property p on p.id = b.property_id
          where b.org_id = ${this.orgId}
            and (exists (select 1 from stay_person sp where sp.booking_id = b.id) or jsonb_array_length(pc.guests) > 0)
            and (b.departure_date < ${today}::date or b.status = 'cancelled'
              or exists (select 1 from registration_filing f where f.booking_id = b.id))`,
    );
    return rows.map((r) => ({
      bookingId: r.id,
      cancelled: r.cancelled,
      authority: AUTHORITIES.includes(r.authority as Authority) ? (r.authority as Authority) : null,
      timezone: r.timezone,
      departureDate: r.departure,
      filedAt: r.filed_at,
    }));
  }

  /** The answers about the guests go; that there were some, and that they were sent, stays. */
  async forget(bookingId: string, at: string): Promise<number> {
    const rows = await this.tx
      .delete(s.stayPerson)
      .where(eq(s.stayPerson.bookingId, bookingId))
      .returning({ id: s.stayPerson.id });
    await this.answer(bookingId, { guests: [], forgottenAt: at });
    await this.tx
      .update(s.registrationFiling)
      .set({ fingerprint: "" })
      .where(eq(s.registrationFiling.bookingId, bookingId));
    return rows.length;
  }
}
