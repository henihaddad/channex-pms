import {
  credentialWindow,
  Id,
  localToInstant,
  maskCredential,
  pickLanguage,
  readLanguages,
  type CodeInForce,
  type CodeMaker,
  type CredentialWindow,
  type Crypto,
  type DoorCode,
  type NoWayIn,
  type Opens,
  type Reads,
  type Setter,
  type StayToOpen,
  type TemplateContext,
  type Way,
  type WayIn,
  type WayInState,
} from "@pms/core";
import { sql, type SQL } from "drizzle-orm";
import * as s from "../schema/index.js";
import { todayThere } from "../moments.js";
import { ACTING_USER, ASKED_BY, isoAt, rawRows, uuids, type Tx } from "../tenant.js";
import { HOUSE_TIMES } from "./operations.js";

/** The code `ac` opens the door when its guest comes (OPS-15): the door knows it, and early enough. */
export const DOOR_KNOWS = sql`(ac.set_at is not null and (ac.set_from is null or ac.set_from <= ac.valid_from))`;

/** The code `ac` is in force where its guest is: not one of a place they were moved away from. */
const OPENS_NOW = sql`(ac.revoked_at is null and ac.property_id = (select h.property_id from booking h where h.id = ac.booking_id))`;

/** Somebody has to put the code `ac` on the door, or give it the hours of the stay: `dueAtDoor` in SQL. */
const DUE = sql`(ac.set_at is null or ac.set_from > ac.valid_from or ac.set_to < ac.valid_to
  or ac.valid_from - ac.set_from >= interval '12 hours' or ac.set_to - ac.valid_to >= interval '12 hours')`;

/** The door of the code `ac` knows one code at a time: whoever cleans changes it there. */
const CLEANER_SETS = sql`coalesce((select w.way = 'per_guest' and w.setter = 'cleaner' and w.opens = ac.opens from way_in w
  where w.property_id = ac.property_id and w.unit_id is not distinct from ac.unit_id), false)`;

/** The room of a place that is let as a whole, for the place of a booking `b`. */
const ONLY_ROOM = sql`(select u.id from unit u where u.property_id = b.property_id and u.is_system_managed and u.archived_at is null limit 1)`;

/** Where the way in of a booking `b` stands: a `WayInState` (spec 08 §8.4a). */
export const WAY_IN: SQL = sql`(select case
      when c.n > 0 and not c.known then 'not_set'
      when w.rooms and exists (select 1 from booking_room br where br.booking_id = b.id and br.assigned_unit_id is null) then 'no_room'
      when c.n > 0 then case when c.told then 'told' else 'ready' end
      when w.met then 'met' when w.door then 'not_set' else 'none' end
    from (select count(*) as n, bool_and(${DOOR_KNOWS}) as known, bool_and(ac.delivery_state = 'delivered') as told
        from access_credential ac where ac.booking_id = b.id and ${OPENS_NOW}) c,
      (select coalesce(bool_or(wi.unit_id is null and wi.way = 'met'), false) as met, coalesce(bool_or(wi.unit_id is null and wi.way <> 'met'), false) as door,
          coalesce(bool_or(wi.unit_id is not null), false) as rooms
        from way_in wi where wi.property_id = b.property_id) w)`;

/** What an automatic message waits for, in its words. */
export const NOTHING_TO_TELL: Partial<Record<WayInState, NoWayIn>> = {
  none: "no_way_in",
  no_room: "no_room",
  not_set: "code_not_set",
};

/** A way in as its host keeps it; the code itself stays covered. */
export interface KeptWay extends Omit<WayIn, "code"> {
  id: string;
  propertyId: string;
  codeMasked: string | null;
  notes: Record<string, string>;
  mainLocale: string;
  staffNote: string | null;
  since: string;
}

export interface WayToSave {
  unitId: string | null;
  way: Way;
  opens: Opens;
  /** A new code; null keeps the one there is, or there is none to keep. */
  code: string | null;
  digits: number;
  setter: Setter;
  notes: Record<string, string>;
  mainLocale: string;
  staffNote: string | null;
}

/** A stay with the codes it has, and those it had and could have again; newest first. */
export interface StayWithCodes extends StayToOpen {
  bookingId: string;
  propertyId: string;
  codes: CodeInForce[];
  was: CodeInForce[];
}

/** A code for one stay, about to be kept. */
export interface NewCode {
  propertyId: string;
  bookingId: string;
  unitId: string | null;
  opens: Opens;
  madeBy: CodeMaker;
  code: string;
  window: CredentialWindow;
  /** The door knows it already. */
  set: boolean;
  /** With these hours; without, the lock knows none and just opens. */
  hours: boolean;
  issuedBy: string;
  /** When it was made and put there, where that is not now. */
  at?: string;
}

/** A guest's code as the console shows it: covered. */
export interface ShownCode {
  id: string;
  bookingId: string;
  unitId: string | null;
  room: string | null;
  madeBy: CodeMaker;
  opens: Opens;
  masked: string;
  validFrom: string;
  validTo: string;
  setAt: string | null;
  /** What somebody has to do at the door: put it in, or give it the hours of the stay. */
  due: "code" | "hours" | null;
  /** The door knows one code at a time: this one takes the place of the last. */
  alone: boolean;
  /** The guest knows it. */
  told: boolean;
}

/** Somebody has to go to a door, or to the lock's app. */
export interface CodeToDo extends ShownCode {
  propertyId: string;
  propertyTitle: string;
  timezone: string;
  guest: string | null;
  arrivalDate: string;
  departureDate: string;
  /** Whoever cleans before this guest does it. */
  byCleaner: boolean;
}

/** The next guest of a place nobody has said the way in of. */
export interface UnsaidPlace {
  propertyId: string;
  propertyTitle: string;
  guest: string | null;
  arrivalDate: string;
}

/** A place with the rooms a guest gets one of; none where it is let as a whole. */
export interface PlaceToEnter {
  id: string;
  title: string;
  city: string | null;
  timezone: string;
  photoUrl: string | null;
  rooms: Array<{ unitId: string; name: string }>;
}

/** Somebody who has been told a code. */
export interface CodeHolder {
  bookingId: string;
  unitId: string | null;
  name: string | null;
  departureDate: string;
}

/** What a cleaner is asked to put on a door, with the clean before a guest comes. */
export interface CodeForClean {
  taskId: string;
  codeId: string;
  code: string;
  opens: Opens;
  /** The door knows it. */
  set: boolean;
  arrivalDate: string;
}

/** How the host's own people get into a place. */
export interface StaffWay {
  propertyId: string;
  unitId: string | null;
  opens: Opens;
  /** What opens it today; null where the lock's app gives everybody their own. */
  code: string | null;
  note: string | null;
}

const SHOWN = sql`ac.id, ac.booking_id as "bookingId", ac.unit_id as "unitId", u.name as room, ac.made_by as "madeBy", ac.opens, ac.value_masked as masked,
  ${isoAt(sql`ac.valid_from`)} as "validFrom", ${isoAt(sql`ac.valid_to`)} as "validTo", ${isoAt(sql`ac.set_at`)} as "setAt",
  case when ac.set_at is null then 'code' when ${DUE} then 'hours' end as due, ${CLEANER_SETS} as alone, ac.delivery_state = 'delivered' as told`;

/** The clean still to come that puts the code `ac` on its door: the last one before the arrival. */
const cleanBefore = (nowIso: string): SQL =>
  sql`(select tt.id from turnover_task tt
    where tt.unit_id = coalesce(ac.unit_id, ${ONLY_ROOM}) and tt.state in ('planned', 'assigned', 'accepted', 'on_site')
      and tt.date between ${todayThere(nowIso)} - 1 and b.arrival_date order by tt.date desc, tt.window_from desc limit 1)`;

/** The places and rooms guests get into, the codes of each stay, and what the doors know of them. */
export class DrizzleAccessRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
    private readonly crypto: Crypto,
  ) {}

  // ---- ways in -------------------------------------------------------------------------------------

  /** Every place guests can come to, or one of them. */
  async places(propertyId?: string): Promise<PlaceToEnter[]> {
    return rawRows<PlaceToEnter>(
      this.tx,
      sql`select p.id, p.title, nullif(p.address->>'city', '') as city, p.timezone,
            coalesce((select ph.storage_key from photo ph where ph.property_id = p.id order by ph.position, ph.id limit 1),
              p.settings #>> '{content,photos,0}') as "photoUrl",
            coalesce((select json_agg(json_build_object('unitId', u.id, 'name', u.name) order by u.name, u.id)
              from unit u where u.property_id = p.id and u.archived_at is null and not u.is_system_managed), '[]'::json) as rooms
          from property p where p.org_id = ${this.orgId} and p.archived_at is null ${propertyId ? sql`and p.id = ${propertyId}` : sql``}
          order by p.title, p.id`,
    );
  }

  /** The ways into some places, or into all: the place's own first, then its rooms'. */
  async ways(propertyIds?: readonly string[]): Promise<KeptWay[]> {
    const rows = await this.readWays(propertyIds);
    const out: KeptWay[] = [];
    for (const { codeEnc: _, staffNoteEnc, ...w } of rows)
      out.push({ ...w, staffNote: staffNoteEnc ? await this.crypto.open(staffNoteEnc) : null });
    return out;
  }

  /** The same with their codes, for whoever gives them to the stays. */
  async openWays(propertyId: string): Promise<WayIn[]> {
    const out: WayIn[] = [];
    for (const w of await this.readWays([propertyId]))
      out.push({
        unitId: w.unitId,
        way: w.way,
        opens: w.opens,
        code: w.codeEnc ? await this.crypto.open(w.codeEnc) : null,
        digits: w.digits,
        setter: w.setter,
      });
    return out;
  }

  private readWays(
    propertyIds?: readonly string[],
  ): Promise<
    Array<Omit<KeptWay, "staffNote"> & { codeEnc: string | null; staffNoteEnc: string | null }>
  > {
    return rawRows(
      this.tx,
      sql`select w.id, w.property_id as "propertyId", w.unit_id as "unitId", w.way, w.opens, w.code_enc as "codeEnc", w.code_masked as "codeMasked", w.digits, w.setter,
            w.notes, w.main_locale as "mainLocale", w.staff_note_enc as "staffNoteEnc", ${isoAt(sql`w.since`)} as since
          from way_in w left join unit u on u.id = w.unit_id
          where w.org_id = ${this.orgId} and u.archived_at is null ${propertyIds ? sql`and w.property_id = any(${uuids(propertyIds)})` : sql``}
          order by w.property_id, w.unit_id is not null, u.name, w.id`,
    );
  }

  /**
   * How guests get into this place from now on; rooms left out have no code of their own. A code
   * that stays the same keeps the day since when it has been the code.
   */
  async saveWays(propertyId: string, ways: readonly WayToSave[], nowIso: string): Promise<void> {
    const had = new Map((await this.readWays([propertyId])).map((w) => [w.unitId, w]));
    await this.tx.execute(
      sql`delete from way_in where org_id = ${this.orgId} and property_id = ${propertyId}
            and not (id = any(${uuids(ways.flatMap((w) => had.get(w.unitId)?.id ?? []))}))`,
    );
    for (const w of ways) {
      const was = had.get(w.unitId);
      const old = was?.codeEnc ? await this.crypto.open(was.codeEnc) : null;
      const code = w.way === "fixed" ? (w.code ?? old) : null;
      if (w.way === "fixed" && code === null) throw new RangeError("a fixed code is missing");
      const same = was?.way === w.way && was.opens === w.opens && old === code;
      const row = {
        way: w.way,
        opens: w.opens,
        codeEnc: code === null ? null : await this.crypto.seal(code),
        codeMasked: code === null ? null : maskCredential(code),
        digits: w.digits,
        setter: w.setter,
        notes: w.notes,
        mainLocale: w.mainLocale,
        staffNoteEnc: w.staffNote ? await this.crypto.seal(w.staffNote) : null,
        since: same ? was.since : nowIso,
        updatedBy: ACTING_USER,
        updatedAt: nowIso,
      };
      if (was)
        await this.tx
          .update(s.wayIn)
          .set(row)
          .where(sql`id = ${was.id}`);
      else
        await this.tx.insert(s.wayIn).values({
          id: Id.next(),
          orgId: this.orgId,
          propertyId,
          unitId: w.unitId,
          ...row,
        });
    }
  }

  /** Since when each of these places says how guests get in. */
  async saidSince(propertyIds: readonly string[]): Promise<Map<string, string>> {
    if (propertyIds.length === 0) return new Map<string, string>();
    const rows = await rawRows<{ id: string; at: string }>(
      this.tx,
      sql`select property_id as id, ${isoAt(sql`min(created_at)`)} as at from way_in
          where org_id = ${this.orgId} and property_id = any(${uuids(propertyIds)}) group by property_id`,
    );
    return new Map(rows.map((r) => [r.id, r.at]));
  }

  /** The code of a place or of one of its rooms, for somebody who may see it. */
  async codeOfWay(id: string): Promise<{ code: string; propertyId: string } | null> {
    const [w] = await rawRows<{ codeEnc: string | null; propertyId: string }>(
      this.tx,
      sql`select code_enc as "codeEnc", property_id as "propertyId" from way_in where id = ${id} and org_id = ${this.orgId}`,
    );
    return w?.codeEnc
      ? { code: await this.crypto.open(w.codeEnc), propertyId: w.propertyId }
      : null;
  }

  // ---- the codes of the stays (INV-14) ---------------------------------------------------------------

  /**
   * The stays of a place that are not over yet, or these bookings, with the codes they have. A
   * booking whose room nobody has matched yet gets none, and is left out unless asked for.
   */
  async stays(
    which: { propertyId: string } | { bookingIds: readonly string[]; unmatched?: true },
    nowIso: string,
  ): Promise<StayWithCodes[]> {
    const rows = await rawRows<{
      bookingId: string;
      propertyId: string;
      timezone: string;
      status: string;
      arrival: string;
      departure: string;
      houseIn: string;
      houseOut: string;
      agreedIn: string | null;
      agreedOut: string | null;
      rooms: Array<{ unitId: string | null; from: string; to: string; none: boolean }>;
    }>(
      this.tx,
      sql`select b.id as "bookingId", b.property_id as "propertyId", p.timezone, b.status, b.arrival_date::text as arrival, b.departure_date::text as departure,
            left(coalesce(po.check_in_time, ${HOUSE_TIMES.checkIn}), 5) as "houseIn", left(coalesce(po.check_out_time, ${HOUSE_TIMES.checkOut}), 5) as "houseOut",
            b.agreed_checkin as "agreedIn", b.agreed_checkout as "agreedOut",
            coalesce((select json_agg(json_build_object('unitId', coalesce(br.assigned_unit_id, su.id), 'from', br.checkin_date, 'to', br.checkout_date,
                'none', coalesce(ss.state = 'no_show', false)) order by br.id)
              from booking_room br left join stay_state ss on ss.booking_room_id = br.id where br.booking_id = b.id), '[]'::json) as rooms
          from booking b join property p on p.id = b.property_id
          left join lateral (select check_in_time, check_out_time from policy where property_id = p.id order by id limit 1) po on true
          left join lateral (select ${ONLY_ROOM} as id) su on true
          where b.org_id = ${this.orgId} ${"unmatched" in which ? sql`` : sql`and b.mapping_state = 'mapped'`} and ${
            "propertyId" in which
              ? sql`b.property_id = ${which.propertyId} and b.departure_date >= ${todayThere(nowIso)} - 1
                  and (b.status <> 'cancelled' or exists (select 1 from access_credential x where x.booking_id = b.id and x.revoked_at is null))`
              : sql`b.id = any(${uuids(which.bookingIds)})`
          }`,
    );
    const codes = await this.codes(rows.map((r) => r.bookingId));
    return rows.map((r) => {
      const window = (from: string, to: string): CredentialWindow =>
        credentialWindow({
          arrivalDate: from,
          departureDate: to,
          timezone: r.timezone,
          // the hours agreed with a guest are those of the day they come and of the day they leave
          checkInTime: (from === r.arrival ? r.agreedIn : null) ?? r.houseIn,
          checkOutTime: (to === r.departure ? r.agreedOut : null) ?? r.houseOut,
        });
      return {
        bookingId: r.bookingId,
        propertyId: r.propertyId,
        over:
          r.status === "cancelled"
            ? "cancelled"
            : r.rooms.length > 0 && r.rooms.every((x) => x.none)
              ? "no_show"
              : null,
        window: window(r.arrival, r.departure),
        rooms: r.rooms
          .filter((x) => !x.none)
          .map((x) => ({ unitId: x.unitId, window: window(x.from, x.to) })),
        codes: codes.get(r.bookingId)?.codes ?? [],
        was: codes.get(r.bookingId)?.was ?? [],
      };
    });
  }

  /**
   * The codes in force, and those that could count again: the planner took them back, the door
   * still knows them and the guest has not been told another one since.
   */
  private async codes(
    bookingIds: readonly string[],
  ): Promise<Map<string, Pick<StayWithCodes, "codes" | "was">>> {
    const out = new Map<string, Pick<StayWithCodes, "codes" | "was">>();
    if (bookingIds.length === 0) return out;
    const rows = await rawRows<
      Omit<CodeInForce, "code" | "window" | "setHours" | "elsewhere"> &
        CredentialWindow & {
          elsewhere: { zone: string; left: string | null } | null;
          bookingId: string;
          codeEnc: string;
          setFrom: string | null;
          setTo: string | null;
          gone: boolean;
        }
    >(
      this.tx,
      sql`select ac.id, ac.booking_id as "bookingId", ac.unit_id as "unitId", ac.made_by as "madeBy", ac.opens, ac.value_enc as "codeEnc",
            ${isoAt(sql`ac.valid_from`)} as "validFrom", ${isoAt(sql`ac.valid_to`)} as "validTo", ${isoAt(sql`ac.set_at`)} as "setAt",
            ${isoAt(sql`ac.set_from`)} as "setFrom", ${isoAt(sql`ac.set_to`)} as "setTo", ac.revoked_at is not null as gone,
            case when ac.property_id <> b.property_id then json_build_object('zone', p.timezone,
              'left', coalesce(
                (select max(d.date) + 1 from booking_room br join booking_room_day d on d.booking_room_id = br.id
                  where br.booking_id = ac.booking_id and d.property_id = ac.property_id),
                -- moved on the day they came: no night there, and their bags all the same
                (select (max(m.moved_at) at time zone p.timezone)::date from stay_move m join room_type rt on rt.id = m.from_room_type_id
                  join stay_state ss on ss.booking_room_id = m.booking_room_id
                  where m.booking_id = ac.booking_id and rt.property_id = ac.property_id and ss.checked_in_at < m.moved_at))) end as elsewhere
          from access_credential ac join booking b on b.id = ac.booking_id join property p on p.id = ac.property_id
          where ac.booking_id = any(${uuids(bookingIds)})
            and (ac.revoked_at is null or (ac.removed_at is null and ac.revoke_reason in ('cancelled', 'no_show', 'room_changed', 'way_changed')
              and not exists (select 1 from access_credential n where n.booking_id = ac.booking_id and n.issued_at > ac.issued_at and n.delivery_state = 'delivered')))
          order by ac.revoked_at desc nulls first, ac.issued_at desc, ac.id desc`,
    );
    for (const { bookingId, codeEnc, validFrom, validTo, setFrom, setTo, gone, ...c } of rows) {
      const of = out.get(bookingId) ?? { codes: [], was: [] };
      const { left, zone } = c.elsewhere ?? { left: null, zone: "UTC" };
      of[gone ? "was" : "codes"].push({
        ...c,
        elsewhere: c.elsewhere && {
          until: left && new Date(localToInstant(left, "23:59", zone)).toISOString(),
        },
        code: await this.crypto.open(codeEnc),
        window: { validFrom, validTo },
        setHours: setFrom && setTo ? { validFrom: setFrom, validTo: setTo } : null,
      });
      out.set(bookingId, of);
    }
    return out;
  }

  /** What the doors of a place knew lately: a new guest does not get the code of the one before. */
  async codesSince(propertyId: string, sinceIso: string): Promise<Set<string>> {
    const rows = await rawRows<{ v: string }>(
      this.tx,
      sql`select value_enc as v from access_credential where property_id = ${propertyId} and valid_to > ${sinceIso}::timestamptz and made_by <> 'fixed'`,
    );
    const out = new Set<string>();
    for (const r of rows) out.add(await this.crypto.open(r.v));
    return out;
  }

  async issue(codes: readonly NewCode[], nowIso: string): Promise<string[]> {
    const rows = [];
    for (const c of codes) {
      const at = c.at ?? nowIso;
      // INV-7 / PCI-3: nothing that looks like a card number is kept, sealed or not
      if (/\d{13,19}/.test(c.code.replace(/[\s-]/g, "")))
        throw new RangeError("a door code that looks like a card number (INV-7)");
      rows.push({
        id: Id.next(),
        orgId: this.orgId,
        propertyId: c.propertyId,
        bookingId: c.bookingId,
        unitId: c.unitId,
        opens: c.opens,
        madeBy: c.madeBy,
        valueEnc: await this.crypto.seal(c.code),
        valueMasked: maskCredential(c.code),
        validFrom: c.window.validFrom,
        validTo: c.window.validTo,
        issuedBy: c.issuedBy,
        issuedAt: at,
        setAt: c.set ? at : null,
        setBy: c.set && c.madeBy !== "fixed" ? ASKED_BY : null,
        setFrom: c.set && c.hours ? c.window.validFrom : null,
        setTo: c.set && c.hours ? c.window.validTo : null,
      });
    }
    for (let i = 0; i < rows.length; i += 500)
      await this.tx.insert(s.accessCredential).values(rows.slice(i, i + 500));
    return rows.map((r) => r.id);
  }

  /**
   * The same codes at other hours; one that had been taken back counts again. Where another code has
   * taken its place on the door since, somebody has to put it there again.
   */
  async move(
    codes: ReadonlyArray<{ id: string; opens: Opens; window: CredentialWindow }>,
  ): Promise<void> {
    if (codes.length === 0) return;
    const rows = codes.map((c) => ({ id: c.id, opens: c.opens, ...c.window }));
    await this.tx.execute(
      sql`update access_credential ac set valid_from = x."validFrom", valid_to = x."validTo", opens = x.opens, revoked_at = null, revoke_reason = null, removed_at = null,
            set_at = case when ac.removed_at is null then ac.set_at end, set_from = case when ac.removed_at is null then ac.set_from end, set_to = case when ac.removed_at is null then ac.set_to end
          from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as x(id uuid, opens text, "validFrom" timestamptz, "validTo" timestamptz)
          where ac.id = x.id and ac.org_id = ${this.orgId}`,
    );
  }

  async revoke(codes: ReadonlyArray<{ id: string; why: string }>, nowIso: string): Promise<void> {
    if (codes.length === 0) return;
    await this.tx.execute(
      sql`update access_credential ac set revoked_at = ${nowIso}::timestamptz, revoke_reason = x.why
          from jsonb_to_recordset(${JSON.stringify(codes)}::jsonb) as x(id uuid, why text)
          where ac.id = x.id and ac.org_id = ${this.orgId} and ac.revoked_at is null`,
    );
  }

  /** Where the way in of one stay stands. */
  async stateOf(bookingId: string): Promise<WayInState> {
    const [b] = await rawRows<{ state: WayInState }>(
      this.tx,
      sql`select ${WAY_IN} as state from booking b where b.id = ${bookingId} and b.org_id = ${this.orgId}`,
    );
    return b?.state ?? "none";
  }

  /** The codes of one stay as they stand, front door first. */
  async ofStay(bookingId: string): Promise<ShownCode[]> {
    return this.shown(
      sql`ac.booking_id = ${bookingId} and ${OPENS_NOW}`,
      sql`ac.unit_id is not null, u.name, ac.id`,
    );
  }

  private async shown(which: SQL, order: SQL): Promise<ShownCode[]> {
    return rawRows<ShownCode>(
      this.tx,
      sql`select ${SHOWN} from access_credential ac left join unit u on u.id = ac.unit_id where ac.org_id = ${this.orgId} and ${which} order by ${order}`,
    );
  }

  /** One code in the open, for somebody who may see it. */
  async codeOf(
    id: string,
  ): Promise<{ code: string; bookingId: string; propertyId: string } | null> {
    const [c] = await rawRows<{ v: string; bookingId: string; propertyId: string }>(
      this.tx,
      sql`select value_enc as v, booking_id as "bookingId", property_id as "propertyId" from access_credential where id = ${id} and org_id = ${this.orgId}`,
    );
    return c
      ? { code: await this.crypto.open(c.v), bookingId: c.bookingId, propertyId: c.propertyId }
      : null;
  }

  /** This guest was told how to get in: every code the doors know, by message or on their page. */
  async markTold(...bookingIds: string[]): Promise<void> {
    await this.tx.execute(
      sql`update access_credential ac set delivery_state = 'delivered'
          where ac.booking_id = any(${uuids(bookingIds)}) and ac.org_id = ${this.orgId} and ${OPENS_NOW} and ac.delivery_state <> 'delivered' and ${DOOR_KNOWS}`,
    );
  }

  // ---- what the doors still have to learn (OPS-16) -----------------------------------------------------

  /** Codes somebody has to put on a door before their guest comes, the next guest first. */
  async toSet(q: {
    nowIso: string;
    untilIso: string;
    propertyId?: string;
    bookingId?: string;
  }): Promise<CodeToDo[]> {
    return this.toDo(
      sql`ac.revoked_at is null and ${DUE} and ac.made_by <> 'fixed' and ac.valid_from < ${q.untilIso}::timestamptz and ac.valid_to > ${q.nowIso}::timestamptz
        ${q.propertyId ? sql`and ac.property_id = ${q.propertyId}` : sql``} ${q.bookingId ? sql`and ac.booking_id = ${q.bookingId}` : sql``}`,
      sql`ac.valid_from, ac.id`,
      q.nowIso,
    );
  }

  /**
   * Codes that still open a door although their guest does not come any more, or has another one.
   * Where a door knows one code at a time the next guest's takes its place: only one that somebody
   * was told is worth the walk.
   */
  async toTakeOff(nowIso: string): Promise<CodeToDo[]> {
    return this.toDo(
      sql`ac.revoked_at is not null and ac.set_at is not null and ac.removed_at is null and ac.made_by <> 'fixed' and ac.valid_to > ${nowIso}::timestamptz
        and coalesce(ac.set_to, ac.valid_to) > ${nowIso}::timestamptz and (ac.set_from is not null or ac.delivery_state = 'delivered')`,
      sql`ac.revoked_at desc, ac.id`,
      nowIso,
    );
  }

  /** Places guests come to in these days without anybody having said how they get in. */
  async unsaid(from: string, to: string): Promise<UnsaidPlace[]> {
    const rows = await rawRows<
      Omit<UnsaidPlace, "guest"> & { nameEnc: string | null; surnameEnc: string | null }
    >(
      this.tx,
      sql`select x.* from (
            select distinct on (b.property_id) b.property_id as "propertyId", p.title as "propertyTitle", g.name_enc as "nameEnc", g.surname_enc as "surnameEnc", b.arrival_date::text as "arrivalDate"
            from booking b join property p on p.id = b.property_id left join guest g on g.id = b.guest_id
            where b.org_id = ${this.orgId} and b.status <> 'cancelled' and b.arrival_date between ${from} and ${to} and p.archived_at is null
              and ${WAY_IN} = 'none' and not exists (select 1 from stay_state ss where ss.booking_id = b.id and ss.state <> 'expected')
            order by b.property_id, b.arrival_date, b.id
          ) x order by x."arrivalDate", x."propertyTitle"`,
    );
    const out: UnsaidPlace[] = [];
    for (const { nameEnc, surnameEnc, ...r } of rows)
      out.push({ ...r, guest: await this.nameOf(nameEnc, surnameEnc) });
    return out;
  }

  private async toDo(which: SQL, order: SQL, nowIso: string): Promise<CodeToDo[]> {
    const rows = await rawRows<
      Omit<CodeToDo, "guest"> & { nameEnc: string | null; surnameEnc: string | null }
    >(
      this.tx,
      sql`select ${SHOWN}, ac.property_id as "propertyId", p.title as "propertyTitle", p.timezone, g.name_enc as "nameEnc", g.surname_enc as "surnameEnc",
            b.arrival_date::text as "arrivalDate", b.departure_date::text as "departureDate",
            ${CLEANER_SETS} and ${cleanBefore(nowIso)} is not null as "byCleaner"
          from access_credential ac join property p on p.id = ac.property_id join booking b on b.id = ac.booking_id
          left join guest g on g.id = b.guest_id left join unit u on u.id = ac.unit_id
          where ac.org_id = ${this.orgId} and p.archived_at is null and ${which} order by ${order} limit 200`,
    );
    const out: CodeToDo[] = [];
    for (const { nameEnc, surnameEnc, ...r } of rows)
      out.push({ ...r, guest: await this.nameOf(nameEnc, surnameEnc) });
    return out;
  }

  /**
   * The door knows this code now. In a lock's app it stands beside the others, with its hours; on a
   * door that knows one at a time it takes the place of whatever was there. Answers what was before,
   * for the undo; null when the code is gone.
   */
  async markSet(id: string, nowIso: string): Promise<CodeMark | null> {
    const [c] = await rawRows<
      Omit<CodeMark, "id"> & { propertyId: string; unitId: string | null; alone: boolean }
    >(
      this.tx,
      sql`select ${isoAt(sql`ac.set_at`)} as "setAt", ${isoAt(sql`ac.set_from`)} as "setFrom", ${isoAt(sql`ac.set_to`)} as "setTo", ac.property_id as "propertyId", ac.unit_id as "unitId",
            ${CLEANER_SETS} as alone
          from access_credential ac where ac.id = ${id} and ac.org_id = ${this.orgId} and ac.revoked_at is null for update`,
    );
    if (!c) return null;
    await this.tx.execute(
      sql`update access_credential set set_at = ${nowIso}::timestamptz, set_by = ${ASKED_BY},
            set_from = ${c.alone ? sql`null` : sql`valid_from`}, set_to = ${c.alone ? sql`null` : sql`valid_to`} where id = ${id}`,
    );
    if (c.alone)
      await this.tx.execute(
        sql`update access_credential o set
              removed_at = case when o.revoked_at is not null or o.valid_from < n.valid_from then ${nowIso}::timestamptz end,
              set_at = case when o.revoked_at is not null or o.valid_from < n.valid_from then o.set_at end,
              set_from = null, set_to = null
            from access_credential n
            where n.id = ${id} and o.id <> n.id and o.property_id = n.property_id and o.unit_id is not distinct from n.unit_id
              and o.made_by <> 'fixed' and o.set_at is not null and o.removed_at is null`,
      );
    return { id, setAt: c.setAt, setFrom: c.setFrom, setTo: c.setTo };
  }

  /** It was not on the door after all: what it had taken the place of is still there. */
  async unmarkSet(was: CodeMark): Promise<void> {
    await this.tx.execute(
      sql`update access_credential o set removed_at = null from access_credential n
          where n.id = ${was.id} and n.org_id = ${this.orgId} and o.id <> n.id and o.property_id = n.property_id
            and o.unit_id is not distinct from n.unit_id and o.removed_at = n.set_at`,
    );
    await this.tx.execute(
      sql`update access_credential set set_at = ${was.setAt}::timestamptz, set_from = ${was.setFrom}::timestamptz, set_to = ${was.setTo}::timestamptz
          where id = ${was.id} and org_id = ${this.orgId} and revoked_at is null`,
    );
  }

  /** Taken off the door, or back on the list. */
  async markRemoved(id: string, atIso: string | null): Promise<string | null> {
    const [c] = await rawRows<{ bookingId: string }>(
      this.tx,
      sql`update access_credential set removed_at = ${atIso}::timestamptz where id = ${id} and org_id = ${this.orgId} and revoked_at is not null returning booking_id as "bookingId"`,
    );
    return c?.bookingId ?? null;
  }

  // ---- for the people who clean and repair (OPS-17) -----------------------------------------------------

  /** The code each of these cleans leaves on the door: that of the next guest, where cleaners set it. */
  async forCleans(taskIds: readonly string[]): Promise<CodeForClean[]> {
    if (taskIds.length === 0) return [];
    const rows = await rawRows<Omit<CodeForClean, "code"> & { v: string }>(
      this.tx,
      sql`select tt.id as "taskId", c.id as "codeId", c.v, c.opens, c.set, c.arrival as "arrivalDate"
          from turnover_task tt join unit u on u.id = tt.unit_id
          join way_in w on w.property_id = tt.property_id and w.way = 'per_guest' and w.setter = 'cleaner' and (w.unit_id = tt.unit_id or (w.unit_id is null and u.is_system_managed))
          join lateral (
            select ac.id, ac.value_enc as v, ac.opens, ac.set_at is not null as set, coalesce(br.here_since, br.checkin_date)::text as arrival
            from access_credential ac join booking b on b.id = ac.booking_id
            join booking_room br on br.booking_id = b.id and (br.assigned_unit_id = tt.unit_id or (br.assigned_unit_id is null and u.is_system_managed))
            where ac.property_id = tt.property_id and ac.unit_id is not distinct from w.unit_id and ac.opens = w.opens and ac.revoked_at is null and ac.made_by <> 'fixed'
              and b.status <> 'cancelled' and coalesce(br.here_since, br.checkin_date) >= tt.date
            order by coalesce(br.here_since, br.checkin_date), ac.issued_at desc limit 1) c on true
          where tt.org_id = ${this.orgId} and tt.id = any(${uuids(taskIds)})
            and not exists (select 1 from turnover_task later where later.unit_id = tt.unit_id and later.id <> tt.id and later.state <> 'cancelled'
              and later.date <= c.arrival::date and (later.date, later.window_from, later.id) > (tt.date, tt.window_from, tt.id))`,
    );
    const out: CodeForClean[] = [];
    for (const { v, ...r } of rows) out.push({ ...r, code: await this.crypto.open(v) });
    return out;
  }

  /** How the host's own people get into these places and rooms today. */
  async staffWays(propertyIds: readonly string[]): Promise<StaffWay[]> {
    if (propertyIds.length === 0) return [];
    const rows = await rawRows<
      Omit<StaffWay, "code" | "note"> & { codeEnc: string | null; noteEnc: string | null }
    >(
      this.tx,
      sql`select w.property_id as "propertyId", w.unit_id as "unitId", w.opens, w.staff_note_enc as "noteEnc",
            coalesce(w.code_enc, case when w.setter = 'cleaner' then (select ac.value_enc from access_credential ac
              where ac.property_id = w.property_id and ac.unit_id is not distinct from w.unit_id and ac.set_at is not null and ac.set_from is null and ac.removed_at is null and ac.made_by <> 'fixed'
              order by ac.set_at desc limit 1) end) as "codeEnc"
          from way_in w where w.org_id = ${this.orgId} and w.property_id = any(${uuids(propertyIds)}) order by w.property_id, w.unit_id is not null, w.id`,
    );
    const out: StaffWay[] = [];
    for (const { codeEnc, noteEnc, ...r } of rows)
      out.push({
        ...r,
        code: codeEnc ? await this.crypto.open(codeEnc) : null,
        note: noteEnc ? await this.crypto.open(noteEnc) : null,
      });
    return out;
  }

  // ---- for the host's page ----------------------------------------------------------------------------------

  /** Who was told a code of this place, not one typed for them alone, and can still use it. */
  async holders(propertyId: string, nowIso: string): Promise<CodeHolder[]> {
    const rows = await rawRows<
      Omit<CodeHolder, "name"> & { nameEnc: string | null; surnameEnc: string | null }
    >(
      this.tx,
      sql`select b.id as "bookingId", ac.unit_id as "unitId", g.name_enc as "nameEnc", g.surname_enc as "surnameEnc", b.departure_date::text as "departureDate"
          from access_credential ac join booking b on b.id = ac.booking_id left join guest g on g.id = b.guest_id
          where ac.org_id = ${this.orgId} and ac.property_id = ${propertyId} and ac.made_by <> 'hand' and ac.revoked_at is null and ac.delivery_state = 'delivered'
            and ac.valid_to > ${nowIso}::timestamptz order by ac.valid_to, b.id`,
    );
    const out: CodeHolder[] = [];
    for (const { nameEnc, surnameEnc, ...r } of rows)
      out.push({ ...r, name: await this.nameOf(nameEnc, surnameEnc) });
    return out;
  }

  /** How many guests were told the code each way in has now. */
  async toldSince(): Promise<Map<string, number>> {
    const rows = await rawRows<{ id: string; n: number }>(
      this.tx,
      sql`select w.id, count(ac.id)::int as n from way_in w
          join access_credential ac on ac.property_id = w.property_id and ac.unit_id is not distinct from w.unit_id and ac.made_by = 'fixed'
            and ac.delivery_state = 'delivered' and ac.issued_at >= w.since
          where w.org_id = ${this.orgId} and w.way = 'fixed' group by w.id`,
    );
    return new Map(rows.map((r) => [r.id, r.n]));
  }

  private async nameOf(nameEnc: string | null, surnameEnc: string | null): Promise<string | null> {
    const parts = [
      nameEnc ? await this.crypto.open(nameEnc) : "",
      surnameEnc ? await this.crypto.open(surnameEnc) : "",
    ];
    return parts.join(" ").trim() || null;
  }
}

/** What the door knew of a code before somebody said it does. */
export interface CodeMark {
  id: string;
  setAt: string | null;
  setFrom: string | null;
  setTo: string | null;
}

/** A way in as a look at it shows it: the code covered, and what the host says beside it. */
export interface WayToShow {
  /** Null for the place's own way. */
  unitId: string | null;
  room: string | null;
  way: Way;
  opens: Opens;
  masked: string | null;
  digits: number;
  notes: Record<string, string>;
  mainLocale: string;
}

/**
 * The ways in of these places, looked up once however many guests they are shown for; of their
 * rooms only these, when some are named.
 */
export async function waysIn(
  tx: Tx,
  propertyIds: readonly string[],
  unitIds?: readonly string[],
): Promise<Map<string, WayToShow[]>> {
  const rows = await rawRows<WayToShow & { propertyId: string }>(
    tx,
    sql`select w.property_id as "propertyId", w.unit_id as "unitId", u.name as room, w.way, w.opens, w.code_masked as masked, w.digits, w.notes, w.main_locale as "mainLocale"
        from way_in w left join unit u on u.id = w.unit_id
        where w.property_id = any(${uuids(propertyIds)}) ${unitIds ? sql`and (w.unit_id is null or w.unit_id = any(${uuids(unitIds)}))` : sql``}
        order by w.unit_id is not null, u.name, w.id`,
  );
  const ways = new Map<string, WayToShow[]>();
  for (const { propertyId, ...w } of rows)
    ways.set(propertyId, [...(ways.get(propertyId) ?? []), w]);
  return ways;
}
const forRooms = (ways: readonly WayToShow[], unitIds: readonly string[]): WayToShow[] =>
  ways.filter((w) => w.unitId === null || unitIds.includes(w.unitId));

/**
 * What a guest is told beside the code, or instead of one: the place's words, then their room's.
 * `foreign`: part of it is written in a language they are not known to read.
 */
export async function wayInNote(
  tx: Tx,
  propertyId: string,
  unitIds: readonly string[],
  reads: Reads,
): Promise<{ text: string; foreign: boolean } | null> {
  const ways = await waysIn(tx, [propertyId], unitIds);
  return noteOf(ways.get(propertyId) ?? [], unitIds, reads);
}
export function noteOf(
  ways: readonly WayToShow[],
  unitIds: readonly string[],
  reads: Reads,
): { text: string; foreign: boolean } | null {
  const said = forRooms(ways, unitIds).flatMap(({ notes, mainLocale }) => {
    const written = Object.keys(notes).filter((l) => notes[l]?.trim());
    const main = written.includes(mainLocale) ? mainLocale : (written[0] ?? mainLocale);
    const picked = pickLanguage(written, reads, main);
    const text = notes[picked]?.trim();
    return text ? { text, foreign: !readLanguages(reads).includes(picked.slice(0, 2)) } : [];
  });
  return said.length === 0
    ? null
    : { text: said.map((s) => s.text).join("\n"), foreign: said.some((s) => s.foreign) };
}

export interface WayShown {
  way: "door" | "met" | null;
  codes: DoorCode[];
}

/**
 * What a look at a message shows of a place nobody has booked for this look: its codes covered.
 * `way` null: nobody has said how guests get in.
 */
export async function wayShown(
  tx: Tx,
  propertyId: string,
  unitIds: readonly string[],
): Promise<WayShown> {
  const ways = await waysIn(tx, [propertyId], unitIds);
  return shownOf(ways.get(propertyId) ?? [], unitIds);
}
export function shownOf(ways: readonly WayToShow[], unitIds: readonly string[]): WayShown {
  const rows = forRooms(ways, unitIds);
  const codes = rows
    .filter((r) => r.way !== "met")
    .map((r) => ({ code: r.masked ?? "•".repeat(r.digits), opens: r.opens, room: r.room }));
  return { way: codes.length > 0 ? "door" : rows.length > 0 ? "met" : null, codes };
}

/** The codes that open doors for a guest, front door first; `covered` for a look on a page. */
export async function doorCodes(
  tx: Tx,
  crypto: Crypto,
  bookingId: string,
  covered = false,
): Promise<NonNullable<TemplateContext["access"]>> {
  const rows = await rawRows<{
    v: string;
    masked: string;
    opens: Opens;
    room: string | null;
    validFrom: string;
    validTo: string;
  }>(
    tx,
    sql`select ac.value_enc as v, ac.value_masked as masked, ac.opens, u.name as room, ${isoAt(sql`ac.valid_from`)} as "validFrom", ${isoAt(sql`ac.valid_to`)} as "validTo"
        from access_credential ac left join unit u on u.id = ac.unit_id
        where ac.booking_id = ${bookingId} and ${OPENS_NOW} and ${DOOR_KNOWS} order by ac.unit_id is not null, u.name, ac.id`,
  );
  const codes: DoorCode[] = [];
  for (const r of rows)
    codes.push({
      code: covered ? r.masked : await crypto.open(r.v),
      opens: r.opens,
      room: r.room,
    });
  const [first, ...others] = rows;
  if (!first) return {};
  return {
    codes,
    valid_from: others.reduce((a, r) => (r.validFrom < a ? r.validFrom : a), first.validFrom),
    valid_to: others.reduce((a, r) => (r.validTo > a ? r.validTo : a), first.validTo),
  };
}
