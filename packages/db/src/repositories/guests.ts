import {
  barredBy,
  byText,
  guestFigures,
  guestKeys,
  localTime,
  mailbox,
  maybeSameGuest,
  nameKey,
  nameWords,
  phoneEnd,
  type Booker,
  type Crypto,
  type GuestFigures,
  type GuestStay,
  type KnownGuest,
  type Likeness,
} from "@pms/core";
import { sql, type SQL } from "drizzle-orm";
import { dayThere, todayThere } from "../moments.js";
import { inTurn, isoAt, rawRows, uuids, type Tx } from "../tenant.js";
import { nobodyCameSql } from "./absent.js";
import { BOOKED_AT, BOOKED_AT_ISO } from "./booked-at.js";
import { providerCodeSql } from "./channel-name.js";
import {
  apartFrom,
  holdRows,
  knownGuest,
  leaveBehind,
  onFile,
  openGuests,
  PERSON,
  standFor,
  type GuestDesk,
  type OpenGuest,
} from "./guest-writing.js";
import { STAY_TOTAL } from "./money.js";

export const GUEST_PILLS = ["all", "returning", "news", "noted", "barred"] as const;
export type GuestPill = (typeof GUEST_PILLS)[number];
/** What a list may be cut down to: by a pill, or to the guests to win back for a direct stay. */
export const GUEST_LISTS = [...GUEST_PILLS, "winBack"] as const;
export type GuestCut = (typeof GUEST_LISTS)[number];
export const GUEST_ORDERS = ["latest", "stays", "nights"] as const;
export type GuestOrder = (typeof GUEST_ORDERS)[number];

/** How far a search goes beyond names, whole addresses and numbers, and reservation codes. */
export interface GuestSearch {
  /** They may read addresses and numbers, so a part of one is enough. */
  contacts?: boolean;
  /** Whether what was typed names this country, two letters: only the page knows its language. */
  country?: (code: string) => boolean;
}

export interface GuestQuery extends GuestSearch {
  today: string;
  pill: GuestCut;
  order: GuestOrder;
  /** What somebody typed: words of a name, an address, a number, a country or a reservation code. */
  q?: string | undefined;
  limit: number;
  offset?: number;
}

/** How many guests each filter finds, and what else the page counts. */
export type GuestCounts = Record<GuestCut | "directAfterChannel", number>;

/** A guest as a list shows them. Names are opened as on the reservation list, contacts are not. */
export interface GuestListRow {
  id: string;
  name: string;
  country: string | null;
  language: string | null;
  /** An address and a number of their own: one that a channel lends stops working after the stay. */
  hasEmail: boolean;
  hasPhone: boolean;
  figures: GuestFigures;
  properties: string[];
  /** The stay they are here for, or come for next, or came for last. */
  bookingId: string | null;
  rating: number | null;
  /** The latest note about them, or pinned to one of their stays. */
  note: string | null;
  barred: boolean;
  /** They said yes to news, did not take it back, and have an address of their own. */
  news: boolean;
}

/** How to reach a guest: the latest of their own, or what a channel lent them for a stay. */
export interface GuestContact {
  name: string;
  surname: string;
  email: string | null;
  phone: string | null;
}

/** Two guests who may be one person, and what says so. */
export interface MaybeSame {
  one: string;
  other: string;
  by: Likeness;
}

/** That somebody is not wanted back: since when, an ISO instant, who said so and why. */
export interface Barring {
  since: string;
  saidBy: string | null;
  why: string;
}

/** The same as it stands on one guest row: who said so by id, the reason sealed. */
export interface BarredRow {
  id: string;
  since: string;
  saidBy: string | null;
  why: string;
}

/** A guest who is not wanted back, under each name and contact they booked with. */
export interface BarredGuest extends KnownGuest, Barring {
  person: string;
}

/** Who a guest row is here, and whether they are welcome. */
export interface GuestStanding {
  person: string;
  /** The day their data was erased, an ISO instant; there is nothing more to say then. */
  erasedAt: string | null;
  /** They are not wanted back, or look like somebody who is not. */
  unwanted: (Barring & { person: string; name: string; by: Likeness }) | null;
}

/** A stay to come of somebody who is not wanted back, or looks like it. */
export interface BarredStay {
  bookingId: string;
  propertyId: string;
  propertyTitle: string;
  otaName: string | null;
  arrivalDate: string;
  departureDate: string;
  person: string;
  by: Likeness;
}

/** A stay as the figures of its guest need it, and what else a list shows of it. */
type StayRow = GuestStay & {
  id: string;
  guestId: string;
  propertyTitle: string;
  rating: number | null;
  note: string | null;
};

/** Any of these texts, in a condition. */
const anyOf = (texts: readonly string[]): SQL =>
  sql`(select jsonb_array_elements_text(${JSON.stringify([...new Set(texts)])}::jsonb))`;

/** Whoever has one name with more people than this has a common name, not many profiles. */
const NAMESAKES = 4;
/** What may be one person is looked at by hand. */
const PILE = 200;

/**
 * The people who booked (spec 08 §8.12). A person is the guest rows that point at one of them, and
 * everything about them is read across their stays. What this repository changes is who is whom,
 * whether they are wanted back and whether they want news: never what they booked.
 */
export class DrizzleGuestRepository {
  private readonly desk: GuestDesk;

  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
    private readonly crypto: Crypto,
  ) {
    this.desk = { tx, orgId, crypto };
  }

  /** The person this guest row belongs to; null when there is none. */
  async personOf(id: string): Promise<string | null> {
    const [g] = await rawRows<{ person: string }>(
      this.tx,
      sql`select ${PERSON} as person from guest g where g.id = ${id}`,
    );
    return g?.person ?? null;
  }

  /** Every row of a person, the first one first. */
  async rowsOfPerson(person: string): Promise<OpenGuest[]> {
    return openGuests(
      this.desk,
      sql`g.id = ${person} or g.same_as = ${person} order by g.created_at, g.id`,
    );
  }

  /**
   * A page of the guests, and how many each filter finds. Every booking and every guest is read once
   * and added up per person; what a page shows is then looked up for its people alone, and
   * counted by core, as on the page of one guest.
   */
  async list(
    q: GuestQuery,
  ): Promise<{ rows: GuestListRow[]; matching: number; counts: GuestCounts }> {
    const { page, ...counted } = await this.find(q, sql`limit ${q.limit} offset ${q.offset ?? 0}`);
    return { rows: await this.of(page, q.today), ...counted };
  }

  /** The same list to its end, for a file. */
  async all(q: Omit<GuestQuery, "limit" | "offset">): Promise<GuestListRow[]> {
    const { page } = await this.find(q, sql``);
    return inParts(page, (persons) => this.of(persons, q.today));
  }

  private async find(
    q: Omit<GuestQuery, "limit" | "offset">,
    part: SQL,
  ): Promise<{ page: string[]; matching: number; counts: GuestCounts }> {
    const found = q.q?.trim() ? await this.matching(q.q, q) : null;
    const pills: Record<GuestCut, SQL> = {
      all: sql`true`,
      returning: sql`stays > 1`,
      news: sql`news`,
      noted: sql`noted`,
      barred: sql`barred`,
      winBack: sql`news and left_channel is not null`,
    };
    const orders: Record<GuestOrder, SQL> = {
      latest: sql`booked desc`,
      stays: sql`stays desc, nights desc, booked desc`,
      nights: sql`nights desc, stays desc, booked desc`,
    };
    const meant = sql`${pills[q.pill]} and ${found === null ? sql`true` : sql`person::text in ${anyOf(found)}`}`;
    const [r] = await rawRows<{ page: string[]; matching: number; counts: GuestCounts }>(
      this.tx,
      sql`${this.people()}
        select coalesce((select json_agg(x.person) from (select person from people where ${meant} order by ${orders[q.order]}, person ${part}) x), '[]'::json) as page,
          (select count(*)::int from people where ${meant}) as matching,
          (select json_build_object('all', count(*), 'returning', count(*) filter (where ${pills.returning}), 'news', count(*) filter (where news),
              'noted', count(*) filter (where noted), 'barred', count(*) filter (where barred),
              'directAfterChannel', count(*) filter (where booked_direct >= left_channel), 'winBack', count(*) filter (where ${pills.winBack}))
            from people) as counts`,
    );
    return r!;
  }

  /** Every person with what they are filtered and sorted by: `people`, to be read by what follows. */
  private people(): SQL {
    return sql`with nobody as materialized (
          select b.id from booking b where b.id in (select ss.booking_id from stay_state ss where ss.state = 'no_show') and ${nobodyCameSql()}
        ), pinned as materialized (select n.subject_id from note n where n.pinned),
        said as (
          select (select ${PERSON} from guest g where g.id = b.guest_id and g.erased_at is null) as person,
            b.status <> 'cancelled' and b.id not in (select id from nobody) as stay, b.departure_date - b.arrival_date as nights, b.departure_date as departure,
            case when ${providerCodeSql(sql`b.ota_name`)} = 'direct' then ${dayThere(BOOKED_AT)} end as direct_on, b.created_at as booked,
            b.id in (select subject_id from pinned) as noted, false as barred, false as own, null::timestamptz as yes, null::timestamptz as no
          from booking b join property p on p.id = b.property_id where b.guest_id is not null
          union all
          select ${PERSON}, false, 0, null, null, null, g.id in (select subject_id from pinned), g.barred_at is not null,
            g.email_enc is not null and not g.email_lent, g.news_at, g.no_news_at
          from guest g where g.erased_at is null
        ), people as materialized (
          select person, count(*) filter (where stay)::int as stays, coalesce(sum(nights) filter (where stay), 0)::int as nights, coalesce(max(booked), 'epoch') as booked,
            min(departure) filter (where stay and direct_on is null) as left_channel, max(direct_on) filter (where stay) as booked_direct,
            bool_or(noted) as noted, bool_or(barred) as barred, bool_or(own) and coalesce(max(yes) > coalesce(max(no), '-infinity'), false) as news
          from said where person is not null group by person)`;
  }

  /** The people by id, in that order, with their figures. */
  async of(persons: readonly string[], today: string): Promise<GuestListRow[]> {
    if (persons.length === 0) return [];
    const guests = await openGuests(
      this.desk,
      sql`g.id = any(${uuids(persons)}) or g.same_as = any(${uuids(persons)})`,
    );
    const marks = await rawRows<{ person: string; barred: boolean; news: boolean; note: string }>(
      this.tx,
      sql`select ${PERSON} as person, bool_or(g.barred_at is not null) as barred, coalesce(max(g.news_at) > coalesce(max(g.no_news_at), '-infinity'), false) as news,
            (array_agg(n.body order by n.created_at desc) filter (where n.body is not null))[1] as note
          from guest g left join lateral (select x.body, x.created_at from note x where x.subject_type = 'guest' and x.subject_id = g.id order by x.created_at desc limit 1) n on true
          where g.id = any(${uuids(persons)}) or g.same_as = any(${uuids(persons)}) group by 1`,
    );
    const mark = new Map(marks.map((m) => [m.person, m]));
    const person = new Map(guests.map((g) => [g.id, g.person]));
    const rowsOf = grouped(guests, (g) => g.person);
    const staysOf = grouped(await this.staysOf([...person.keys()]), (s) => person.get(s.guestId)!);
    return persons.flatMap((id) => {
      const [m, rows, stays = []] = [mark.get(id), rowsOf.get(id), staysOf.get(id)];
      return m && rows ? [asListed(id, { rows, stays, today, ...m })] : [];
    });
  }

  /** What these guest rows booked, the latest booking last. */
  private async staysOf(rows: readonly string[]): Promise<StayRow[]> {
    if (rows.length === 0) return [];
    const stays = await rawRows<StayRow>(
      this.tx,
      sql`select b.id, b.guest_id as "guestId", p.title as "propertyTitle", b.status, ${nobodyCameSql()} as "nobodyCame", b.arrival_date::text as "arrivalDate",
            b.departure_date::text as "departureDate", b.currency, ${STAY_TOTAL}::bigint as "totalMinor", b.ota_name as "otaName",
            ${dayThere(BOOKED_AT)}::text as "bookedOn",
            (select r.rating from review r where r.booking_id = b.id order by r.inserted_at desc limit 1) as rating,
            (select n.body from note n where n.subject_type = 'booking' and n.subject_id = b.id and n.pinned order by n.created_at desc limit 1) as note
          from booking b join property p on p.id = b.property_id where b.guest_id = any(${uuids(rows)}) order by b.created_at, b.id`,
    );
    return stays.map((stay) => ({ ...stay, totalMinor: Number(stay.totalMinor) }));
  }

  /** A few of the people something typed is about, whoever booked last first. */
  async search(
    typed: string,
    q: Pick<GuestQuery, "today" | "limit"> & GuestSearch,
  ): Promise<GuestListRow[]> {
    return this.latest(await this.matching(typed, q), q);
  }

  /** A few of the people that `matching` found, whoever booked last first. */
  async latest(
    found: readonly string[],
    q: Pick<GuestQuery, "today" | "limit">,
  ): Promise<GuestListRow[]> {
    if (found.length === 0) return [];
    const latest = await rawRows<{ person: string }>(
      this.tx,
      sql`select ${PERSON} as person from guest g where ${PERSON}::text in ${anyOf(found)} and g.erased_at is null
          group by 1 order by max(g.created_at) desc, 1 limit ${q.limit}`,
    );
    return this.of(
      latest.map((g) => g.person),
      q.today,
    );
  }

  /**
   * The people something typed is about: every word begins a word of the name, or it is their
   * address, their number, their country or a reservation code. Names are sealed, so all of them
   * are opened here: thirty thousand take a third of a second.
   *
   * With `contacts` a part of an address or a number is enough. That is for somebody who may read
   * them: anybody else could spell one out, letter by letter.
   */
  async matching(
    typed: string,
    { contacts = false, country = () => false }: GuestSearch = {},
  ): Promise<string[]> {
    const text = typed.trim();
    // the longest first, or in "j jane" the letter would take the name from the word
    const words = nameWords(text).sort((a, b) => b.length - a.length);
    const digits = text.replace(/[\s().+/-]/g, "");
    const number = contacts && /^\d{4,}$/.test(digits) ? digits : null;
    const address = contacts && text.includes("@") ? text.toLowerCase() : null;
    const whole = guestKeys(this.crypto, this.orgId, {
      ...{ name: "", surname: "", email: text, phone: text },
    });
    const sure = await rawRows<{ person: string }>(
      this.tx,
      sql`select (select ${PERSON} from guest g where g.id = b.guest_id and g.erased_at is null) as person from booking b
            where b.guest_id is not null and b.ota_reservation_code is not null and lower(b.ota_reservation_code) = ${text.toLowerCase()}
          union select ${PERSON} from guest g where g.erased_at is null and (g.email_key = ${whole.email} or g.phone_key = ${whole.phone})`,
    );
    const found = new Set(sure.flatMap((b) => (b.person ? [b.person] : [])));
    if (words.length === 0 && !number) return [...found];
    const rows = await rawRows<{
      person: string;
      name: string;
      surname: string;
      country: string | null;
      email: string | null;
      phone: string | null;
    }>(
      this.tx,
      sql`select ${PERSON} as person, g.name_enc as name, g.surname_enc as surname, g.country, ${address ? sql`g.email_enc` : sql`null`} as email, ${number ? sql`g.phone_enc` : sql`null`} as phone
          from guest g where g.erased_at is null`,
    );
    const open = this.crypto.open.bind(this.crypto);
    const there = new Set(
      [...new Set(rows.flatMap((r) => r.country ?? []))].filter((code) => country(code)),
    );
    for (const r of rows) {
      if (r.country && there.has(r.country)) found.add(r.person);
      if (found.has(r.person)) continue;
      const hit = address
        ? r.email !== null && (await open(r.email)).toLowerCase().includes(address)
        : number
          ? r.phone !== null && (await open(r.phone)).replace(/\D/g, "").includes(number)
          : begins(words, nameWords(await open(r.name), await open(r.surname)));
      if (hit) found.add(r.person);
    }
    return [...found];
  }

  /** The latest contact a person booked with: what is their own before what a channel lent them. */
  async contacts(persons: readonly string[]): Promise<Map<string, GuestContact>> {
    const guests = await inParts(persons, (part) =>
      openGuests(
        this.desk,
        sql`g.id = any(${uuids(part)}) or g.same_as = any(${uuids(part)}) order by g.created_at desc, g.id desc`,
      ),
    );
    return new Map(
      [...grouped(guests, (g) => g.person)].map(([person, rows]) => {
        const { name, surname } = rows[0]!;
        const mail = rows.find((g) => g.email && !g.emailLent) ?? rows.find((g) => g.email);
        const call = rows.find((g) => g.phone && !g.phoneLent) ?? rows.find((g) => g.phone);
        const [email, phone] = [mail?.email ?? null, call?.phone ?? null];
        return [person, { name, surname, email, phone }];
      }),
    );
  }

  /** Who else may be this person: nobody has said no yet, and the rules do not say yes (GST-2). */
  async maybeSame(person: string): Promise<MaybeSame[]> {
    const rows = await this.rowsOfPerson(person);
    const others = await openGuests(
      this.desk,
      sql`g.erased_at is null and ${PERSON} <> ${person} and ${this.markedLike(rows.filter((g) => !g.erased))}
        order by g.created_at desc limit ${PILE}`,
    );
    const apart = await apartFrom(this.tx, person);
    return couples(
      [...rows, ...others].filter((g) => !g.erased && !apart.has(g.person)),
      () => false,
    )
      .filter((c) => c.one === person || c.other === person)
      .map((c) => ({ one: person, other: c.one === person ? c.other : c.one, by: c.by }));
  }

  /** Rows of `guest g` with an address, a number or a name in common with one of these. */
  private markedLike(guests: readonly Booker[]): SQL {
    const keys = guests.map((g) => guestKeys(this.crypto, this.orgId, g));
    const any = (of: "email" | "phone" | "name"): SQL =>
      anyOf(keys.flatMap((k) => (k[of] ? [k[of]] : [])));
    return sql`(g.email_key in ${any("email")} or g.phone_key in ${any("phone")} or g.name_key in ${any("name")})`;
  }

  /** Everybody who may be two people on file, the latest first: a pile to work through. */
  async pile(limit = PILE): Promise<MaybeSame[]> {
    const shared = (key: SQL, most: number): SQL =>
      sql`select ${key} as key, max(g.created_at) as latest from guest g where ${key} is not null and g.erased_at is null group by ${key}
          having count(distinct ${PERSON}) between 2 and ${most}`;
    const guests = await openGuests(
      this.desk,
      sql`g.id in (
          with shared as materialized (select x.key from (${shared(sql`g.email_key`, NAMESAKES * 2)} union all ${shared(sql`g.phone_key`, NAMESAKES * 2)} union all ${shared(sql`g.name_key`, NAMESAKES)}) x
            order by x.latest desc, x.key limit ${PILE * 2})
          select m.id from guest m where m.erased_at is null and (m.email_key in (select key from shared) or m.phone_key in (select key from shared) or m.name_key in (select key from shared)))
        order by g.created_at desc, g.id desc`,
    );
    const apart = await this.setApart();
    return couples(guests, (one, other) => apart.has(pair(one, other))).slice(0, limit);
  }

  /** Every two people of whom somebody said that they are not the same (`pair`). */
  private async setApart(): Promise<Set<string>> {
    const apart = await rawRows<{ one: string; other: string }>(
      this.tx,
      sql`select (select ${PERSON} from guest g where g.id = a.guest_id) as one, (select ${PERSON} from guest g where g.id = a.other_id) as other from guest_apart a`,
    );
    return new Set(apart.map((a) => pair(a.one, a.other)));
  }

  /**
   * Two guests are one person: `one` stands for both from now on. Whatever was said to keep them
   * apart was a mistake then.
   */
  async join(one: string, other: string): Promise<void> {
    if (one === other) return;
    await holdRows(this.tx, [one, other]);
    await this.askAgain(one, other);
    await standFor(this.tx, one, other);
  }

  /** That two are not the same person was said by mistake. */
  async askAgain(one: string, other: string): Promise<void> {
    await this.tx.execute(sql`
      delete from guest_apart a using guest x, guest y
      where x.id = a.guest_id and y.id = a.other_id
        and ((coalesce(x.same_as, x.id) = ${one} and coalesce(y.same_as, y.id) = ${other}) or (coalesce(x.same_as, x.id) = ${other} and coalesce(y.same_as, y.id) = ${one}))`);
  }

  /** Not the same person: nobody is asked again, and the night joins them no more. */
  async keepApart(one: string, other: string, by: string | null, at: string): Promise<void> {
    if (one === other) return;
    const [first, second] = [one, other].sort(byText) as [string, string];
    await this.tx.execute(sql`
      insert into guest_apart (org_id, guest_id, other_id, said_by, said_at) values (${this.orgId}, ${first}, ${second}, ${by}, ${at})
      on conflict (guest_id, other_id) do nothing`);
  }

  /**
   * Some rows of a person were somebody else's. They leave as one person of their own, whose id is
   * returned. What was said about both stays with both: nobody who is not wanted back gets out of it
   * this way, and nobody who asked for silence gets news.
   */
  async separate(
    person: string,
    rows: readonly string[],
    by: string | null,
    at: string,
  ): Promise<string | null> {
    const parted = await this.part(person, rows);
    if (!parted) return null;
    const { going, staying, head, left } = parted;
    for (const [from, to] of [
      [going, left],
      [staying, head],
    ] as const)
      await this.tx.execute(sql`
        update guest g set barred_at = coalesce(g.barred_at, x.barred_at), barred_by = coalesce(g.barred_by, x.barred_by), barred_why_enc = coalesce(g.barred_why_enc, x.barred_why_enc),
          no_news_at = greatest(g.no_news_at, x.no_news_at)
        from (select (array_agg(o.barred_at order by o.barred_at, o.id))[1] as barred_at, (array_agg(o.barred_by order by o.barred_at, o.id))[1] as barred_by,
            (array_agg(o.barred_why_enc order by o.barred_at, o.id))[1] as barred_why_enc, max(o.no_news_at) as no_news_at from guest o where o.id = any(${uuids(from)})) x
        where g.id = ${to}`);
    await this.keepApart(head, left, by, at);
    return head;
  }

  /**
   * Two guests were joined by mistake, a moment ago: these rows are a person of their own again, as
   * they were, and nothing is said about who they are.
   */
  async undoJoin(person: string, rows: readonly string[]): Promise<string | null> {
    return (await this.part(person, rows))?.head ?? null;
  }

  /** These rows leave the person: who stands for them, and who for those that stay. */
  private async part(
    person: string,
    rows: readonly string[],
  ): Promise<{ going: string[]; staying: string[]; head: string; left: string } | null> {
    await holdRows(this.tx, [person]);
    const all = (await this.rowsOfPerson(person)).map((g) => g.id);
    const going = all.filter((id) => rows.includes(id));
    const staying = all.filter((id) => !rows.includes(id));
    const [head] = going;
    if (!head || staying.length === 0) return null;
    await leaveBehind(this.tx, going);
    await this.tx.execute(sql`update guest set same_as = null where id = ${head}`);
    await this.tx.execute(
      sql`update guest set same_as = ${head} where id = any(${uuids(going)}) and id <> ${head}`,
    );
    return { going, staying, head, left: (await this.personOf(staying[0]!))! };
  }

  /**
   * Somebody here booked for a guest they had picked: the stay is theirs, whatever was typed about
   * them this time and whoever else has that address.
   */
  async bookedFor(bookingId: string, person: string): Promise<void> {
    await holdRows(this.tx, [person]);
    await this.tx.execute(
      sql`update guest g set same_as = ${person} from booking b
          where b.id = ${bookingId} and g.id = b.guest_id and g.id <> ${person} and ${onFile(person)}
            and not exists (select 1 from guest behind where behind.same_as = g.id)
            and not exists (select 1 from booking other where other.guest_id = g.id and other.id <> b.id)`,
    );
  }

  /**
   * Not to be hosted again, and why; the words are sealed. Said again it changes the reason, which
   * can stand on another of their rows: on the one that was barred before two guests became one.
   */
  async bar(person: string, i: { why: string; by: string | null; at: string }): Promise<void> {
    const why = await this.crypto.seal(i.why);
    await this.tx.execute(
      sql`update guest set barred_at = coalesce(barred_at, ${i.at}), barred_by = ${i.by}, barred_why_enc = ${why}
          where id = coalesce((select g.id from guest g where ${PERSON} = ${person} and g.barred_at is not null order by g.barred_at, g.id limit 1), ${person}::uuid)`,
    );
  }

  async welcomeBack(person: string): Promise<void> {
    await this.barAgain(person, []);
  }

  /** What stands on the rows of a person about not hosting them, its reason sealed: for an undo. */
  async barredRows(person: string): Promise<BarredRow[]> {
    return rawRows<BarredRow>(
      this.tx,
      sql`select g.id, ${isoAt(sql`g.barred_at`)} as since, g.barred_by as "saidBy", g.barred_why_enc as why
          from guest g where (g.id = ${person} or g.same_as = ${person}) and g.barred_at is not null order by g.id`,
    );
  }

  /** Exactly this and nothing else is said about hosting them, by whom and since when it was. */
  async barAgain(person: string, said: readonly BarredRow[]): Promise<void> {
    await this.tx.execute(
      sql`update guest g set barred_at = x.since, barred_by = x."saidBy", barred_why_enc = x.why
          from guest m left join jsonb_to_recordset(${JSON.stringify(said)}::jsonb) as x(id uuid, since timestamptz, "saidBy" uuid, why text) on x.id = m.id
          where g.id = m.id and (m.id = ${person} or m.same_as = ${person}) and (m.barred_at is not null or x.id is not null)`,
    );
  }

  /** Since when a person is not wanted back, who said so and why; null for everybody else. */
  async barring(person: string): Promise<Barring | null> {
    return (await this.barrings(sql`${PERSON} = ${person}`))[0] ?? null;
  }

  /** What was said first about each of them. */
  private async barrings(which: SQL): Promise<Array<Barring & { person: string }>> {
    const said = await rawRows<Barring & { person: string }>(
      this.tx,
      sql`select distinct on (1) ${PERSON} as person, ${isoAt(sql`g.barred_at`)} as since, g.barred_why_enc as why,
            (select u.name from "user" u where u.id = g.barred_by) as "saidBy"
          from guest g where g.barred_at is not null and g.erased_at is null and ${which} order by 1, g.barred_at, g.id`,
    );
    return inTurn(said.map((b) => async () => ({ ...b, why: await this.crypto.open(b.why) })));
  }

  /** Everybody who is not wanted back, with each name and contact they booked with, the latest first. */
  async barred(): Promise<BarredGuest[]> {
    const persons = await this.barrings(sql`true`);
    if (persons.length === 0) return [];
    const ids = uuids(persons.map((p) => p.person));
    const rows = await openGuests(
      this.desk,
      sql`(g.id = any(${ids}) or g.same_as = any(${ids})) and g.erased_at is null`,
    );
    const said = new Map(persons.map((p) => [p.person, p]));
    return rows
      .sort((a, b) => byText(b.createdAt, a.createdAt))
      .map((g) => ({ ...g, ...said.get(g.person)! }));
  }

  /**
   * Whether somebody who wants to book is one of them, and by what it looks like it. Not when they
   * are on file as another person of whom somebody said that they are not the same: two who share an
   * address answer each for themselves.
   */
  async notWanted(booker: KnownGuest): Promise<{ guest: BarredGuest; by: Likeness } | null> {
    const barred = await this.barred();
    if (barred.length === 0) return null;
    const onFile = await knownGuest(this.desk, booker);
    const others = onFile ? await apartFrom(this.tx, onFile.person) : new Set<string>();
    return barredBy(
      booker,
      barred.filter((g) => !others.has(g.person)),
    );
  }

  /** Who the guest of a booking is here, for whoever prepares for them; null when there is none. */
  async standing(id: string): Promise<GuestStanding | null> {
    const [row] = await openGuests(this.desk, sql`g.id = ${id}`);
    if (!row) return null;
    const { person } = row;
    if (row.erased) return { person, erasedAt: await this.erasedAt(id), unwanted: null };
    const barred = await this.barred();
    const own = barred.find((g) => g.person === person);
    const others = own || barred.length === 0 ? null : await apartFrom(this.tx, person);
    const found = own
      ? { guest: own, by: "guest" as const }
      : barredBy(
          row,
          barred.filter((g) => !others?.has(g.person)),
        );
    if (!found) return { person, erasedAt: null, unwanted: null };
    const { since, saidBy, why, person: whose } = found.guest;
    // the guest of this stay is called what the stay calls them, whatever they were called before
    const called = [own ? row : found.guest, ...barred.filter((g) => g.person === whose)];
    const name = called.map(fullName).find((n) => n !== "") ?? "";
    return {
      person,
      erasedAt: null,
      unwanted: { since, saidBy, why, name, person: whose, by: found.by },
    };
  }

  private async erasedAt(id: string): Promise<string | null> {
    const [g] = await rawRows<{ at: string | null }>(
      this.tx,
      sql`select ${isoAt(sql`g.erased_at`)} as at from guest g where g.id = ${id}`,
    );
    return g?.at ?? null;
  }

  /**
   * The stays to come of those who are not wanted back, whoever they say they are this time. The stay
   * a guest was here for when the host said so is none of them: it is the one that made them say it.
   */
  async barredToCome(nowIso: string, barred: readonly BarredGuest[]): Promise<BarredStay[]> {
    if (barred.length === 0) return [];
    const persons = uuids([...new Set(barred.map((g) => g.person))]);
    // who it can be first, then what they booked
    const stays = await rawRows<
      Omit<BarredStay, "person" | "by"> & {
        guestId: string;
        bookedAt: string;
        timezone: string;
      }
    >(
      this.tx,
      sql`select b.id as "bookingId", x.id as "guestId", b.property_id as "propertyId", p.title as "propertyTitle", p.timezone, b.ota_name as "otaName",
            b.arrival_date::text as "arrivalDate", b.departure_date::text as "departureDate", ${BOOKED_AT_ISO} as "bookedAt"
          from (select g.id from guest g where g.erased_at is null and (${PERSON} = any(${persons}) or ${this.markedLike(barred)}) offset 0) x
          cross join lateral (select * from booking b where b.guest_id = x.id and b.status <> 'cancelled' and not ${nobodyCameSql()} offset 0) b
          cross join lateral (select p.title, p.timezone from property p where p.id = b.property_id offset 0) p
          where b.arrival_date >= ${todayThere(nowIso)}
          order by b.arrival_date, b.id`,
    );
    if (stays.length === 0) return [];
    const guests = new Map(
      (await openGuests(this.desk, sql`g.id = any(${uuids(stays.map((s) => s.guestId))})`)).map(
        (g) => [g.id, g],
      ),
    );
    const apart = await this.setApart();
    return stays.flatMap(({ guestId, bookedAt, timezone, ...stay }) => {
      const guest = guests.get(guestId)!;
      const own = barred.find((g) => g.person === guest.person);
      const like = barred.filter((g) => !apart.has(pair(g.person, guest.person)));
      const found = own ? { guest: own, by: "guest" as const } : barredBy(guest, like);
      if (!found) return [];
      const { since, person } = found.guest;
      const known =
        bookedAt <= since && stay.arrivalDate <= localTime(Date.parse(since), timezone).date;
      return known ? [] : [{ ...stay, person, by: found.by }];
    });
  }

  /** When a person last said yes to news, and when no: the later of the two counts. */
  async news(person: string): Promise<{ agreedOn: string | null; refusedOn: string | null }> {
    const [said] = await rawRows<{ agreedOn: string | null; refusedOn: string | null }>(
      this.tx,
      sql`select ${isoAt(sql`max(g.news_at)`)} as "agreedOn", ${isoAt(sql`max(g.no_news_at)`)} as "refusedOn"
          from guest g where g.id = ${person} or g.same_as = ${person}`,
    );
    return said ?? { agreedOn: null, refusedOn: null };
  }

  /** They asked for news when they booked on the host's own page. */
  async wantsNews(bookingId: string, at: string): Promise<void> {
    await this.tx.execute(
      sql`update guest set news_at = ${at} where id = (select b.guest_id from booking b where b.id = ${bookingId})`,
    );
  }

  /** They want no news any more; said again with `null` it was a mistake. */
  async wantNoNews(person: string, at: string | null): Promise<void> {
    await this.tx.execute(
      at
        ? sql`update guest set no_news_at = ${at} where id = ${person}`
        : sql`update guest set no_news_at = null where (id = ${person} or same_as = ${person}) and no_news_at is not null`,
    );
  }
}

/** As many people as one statement is asked about: it takes so many values and no more. */
const AT_ONCE = 1_000;

async function inParts<T>(
  ids: readonly string[],
  read: (part: readonly string[]) => Promise<T[]>,
): Promise<T[]> {
  const parts: string[][] = [];
  for (let from = 0; from < ids.length; from += AT_ONCE)
    parts.push(ids.slice(from, from + AT_ONCE));
  return (await inTurn(parts.map((part) => () => read(part)))).flat();
}

function grouped<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(key(item));
    if (group) group.push(item);
    else groups.set(key(item), [item]);
  }
  return groups;
}

/** Every word typed begins another word of the name. */
function begins(typed: readonly string[], name: readonly string[]): boolean {
  const left = [...name];
  return typed.every((word) => {
    const at = left.findIndex((w) => w.startsWith(word));
    if (at >= 0) left.splice(at, 1);
    return at >= 0;
  });
}

const pair = (a: string, b: string): string => (a < b ? `${a} ${b}` : `${b} ${a}`);
const fullName = (g: Pick<OpenGuest, "name" | "surname">): string =>
  `${g.name} ${g.surname}`.trim();
const STRENGTH: readonly Likeness[] = ["guest", "email", "phone", "name"];

/** Which of these rows may be one person's, in pairs of persons: what they have in common most. */
function couples(
  guests: readonly OpenGuest[],
  apart: (one: string, other: string) => boolean,
): MaybeSame[] {
  const marked = guests.flatMap((g) =>
    [mailbox(g.email), phoneEnd(g.phone), nameKey(g.name, g.surname)].flatMap((key) =>
      key ? [{ key, g }] : [],
    ),
  );
  const groups = grouped(marked, (m) => m.key);
  const found = new Map<string, MaybeSame>();
  for (const alike of groups.values())
    for (const [i, { g: a }] of alike.entries())
      for (const { g: b } of alike.slice(i + 1)) {
        if (a.person === b.person || apart(a.person, b.person)) continue;
        const by = maybeSameGuest(a, b);
        const known = found.get(pair(a.person, b.person));
        if (by && (!known || STRENGTH.indexOf(by) < STRENGTH.indexOf(known.by)))
          found.set(pair(a.person, b.person), { one: a.person, other: b.person, by });
      }
  return [...found.values()];
}

function asListed(
  id: string,
  i: {
    rows: readonly OpenGuest[];
    stays: readonly StayRow[];
    today: string;
    barred: boolean;
    news: boolean;
    note: string | null;
  },
): GuestListRow {
  const figures = guestFigures(i.stays, i.today);
  const of = (guestId: string | undefined) => i.rows.find((g) => g.id === guestId);
  const latest = of(i.stays.at(-1)?.guestId) ?? i.rows.at(-1)!;
  const said = [latest, ...[...i.rows].reverse()];
  const happening = i.stays.filter((s) => s.status !== "cancelled" && !s.nobodyCame);
  const wanted = figures.here ? figures.last : (figures.next ?? figures.last);
  const [stay] = happening.filter((s) => s.arrivalDate === wanted);
  const rated = i.stays.filter((s) => s.rating !== null);
  const hasEmail = i.rows.some((g) => g.email !== null && !g.emailLent);
  return {
    id,
    name: fullName(latest),
    country: said.find((g) => g.country)?.country ?? null,
    language: said.find((g) => g.language)?.language ?? null,
    hasEmail,
    hasPhone: i.rows.some((g) => g.phone !== null && !g.phoneLent),
    figures,
    properties: [...new Set(happening.map((s) => s.propertyTitle))].sort((a, b) =>
      a.localeCompare(b),
    ),
    bookingId: (stay ?? i.stays.at(-1))?.id ?? null,
    rating: rated.at(-1)?.rating ?? null,
    note: i.note ?? i.stays.filter((s) => s.note !== null).at(-1)?.note ?? null,
    barred: i.barred,
    news: i.news && hasEmail,
  };
}
