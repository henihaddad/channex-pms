import {
  diffProjection,
  Id,
  projectRevision,
  type BookingRevisionPayload,
  type Crypto,
} from "@pms/core";
import { sql } from "drizzle-orm";
import type { DbHandle } from "../client.js";
import { DrizzleBookingRepository } from "../repositories/bookings.js";
import type { GuestDesk } from "../repositories/guest-writing.js";
import { DrizzleGuestRepository } from "../repositories/guests.js";
import * as s from "../schema/index.js";
import { asSystem, rawRows, withoutTenant, type Tx } from "../tenant.js";
import { createTestDb } from "./index.js";

export type Customer = BookingRevisionPayload["customer"];
export const ANA: Customer = {
  ...{ name: "Ana", surname: "Silva", country: "PT", language: "pt" },
  ...{ email: "ana.silva@gmail.com", phone: "+351 911 222 333" },
};

/** What a channel says about a booking; without an `id` it is a new one. */
export interface Said {
  id?: string;
  status?: "new" | "modified" | "cancelled";
  ota?: string;
  from?: string;
  to?: string;
  at?: string;
  /** What else is in the revision: wishes, an address, a card. */
  more?: Partial<BookingRevisionPayload>;
}

/** One loft in Lisbon whose bookings come in as from a channel, for the tests about guests. */
export class GuestBook {
  readonly org = Id.next();
  readonly property = Id.next();
  readonly roomType = Id.next();
  readonly plan = Id.next();
  readonly today = "2026-12-28";
  readonly now = `${this.today}T10:00:00Z`;
  private seals = 0;
  private said = 0;
  /** Like the real one: no two seals of one text are alike. */
  readonly crypto: Crypto = {
    randomToken: () => "t",
    sha256Hex: (x) => `h:${x}`,
    fingerprint: (x) => `f:${x}`,
    seal: async (p) => `${String((this.seals += 1))}|${Array.from(p).reverse().join("")}`,
    open: async (p) =>
      Array.from(p.slice(p.indexOf("|") + 1))
        .reverse()
        .join(""),
  };

  private constructor(readonly handle: DbHandle) {}

  static async open(slug: string): Promise<GuestBook> {
    const book = new GuestBook(await createTestDb());
    const { org, property, roomType, plan } = book;
    await withoutTenant(book.handle.db, async (tx) => {
      await tx.insert(s.organization).values({
        ...{ id: org, name: "Org", slug, country: "PT", defaultCurrency: "EUR" },
      });
      await tx.insert(s.property).values({
        ...{ id: property, orgId: org, title: "Loft", kind: "single_unit", currency: "EUR" },
        ...{ timezone: "Europe/Lisbon", state: "live" },
        ...{ webhookToken: `${slug}-token`, webhookSecretEnc: "x" },
      });
      await tx.insert(s.roomType).values({
        ...{ id: roomType, orgId: org, propertyId: property, title: "Loft", countOfRooms: 1 },
      });
      await tx.insert(s.ratePlan).values({
        ...{ id: plan, orgId: org, propertyId: property, roomTypeId: roomType },
        ...{ title: "Standard", currency: "EUR" },
      });
    });
    return book;
  }

  close(): Promise<void> {
    return this.handle.close();
  }

  run<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return asSystem(this.handle.db, this.org, fn);
  }

  desk<T>(fn: (desk: GuestDesk) => Promise<T>): Promise<T> {
    return this.run((tx) => fn({ tx, orgId: this.org, crypto: this.crypto }));
  }

  guests<T>(fn: (g: DrizzleGuestRepository) => Promise<T>): Promise<T> {
    return this.run((tx) => fn(new DrizzleGuestRepository(tx, this.org, this.crypto)));
  }

  /** What a channel says about a booking, as the provider hands it over. */
  revision(customer: Customer, over: Said = {}): BookingRevisionPayload {
    this.said += 1;
    const n = String(this.said);
    const { id = `cx-${n}`, status = "new", ota = "Booking.com", more = {} } = over;
    const { from = "2026-10-04", to = "2026-10-06", at = this.now } = over;
    const { name, surname, email: mail, phone, country, language } = customer;
    return {
      ...{ revisionId: Id.next(), bookingId: id, systemId: n, insertedAt: at },
      ...{ propertyId: this.property, status, currency: "EUR", amount: 20_000, customer },
      ...{ arrivalDate: from, departureDate: to, otaName: ota, otaReservationCode: `R${id}` },
      rooms: [
        {
          ...{ checkinDate: from, checkoutDate: to },
          ...{ roomTypeId: this.roomType, ratePlanId: this.plan },
          ...{ days: { [from]: 20_000 }, guests: [{ name, surname }] },
          occupancy: { adults: 2, children: 0, infants: 0 },
        },
      ],
      ...{ services: [], taxes: [] },
      raw: { attributes: { customer: { name, surname, mail, phone, country, language } } },
      ...more,
    };
  }

  /**
   * The same, taken in as every one is. Answers the booking's id. What comes `before` it is done is
   * still a part of taking it in.
   */
  async say(
    customer: Customer,
    over: Said = {},
    before: (tx: Tx) => Promise<unknown> = () => Promise.resolve(),
  ): Promise<string> {
    const rev = this.revision(customer, over);
    return this.run(async (tx) => {
      const repo = new DrizzleBookingRepository(tx, this.org, this.crypto);
      const prev = await repo.loadProjection(rev.bookingId);
      const next = projectRevision(rev, prev?.bookingId ?? Id.next(), prev);
      await repo.applyRevision({
        ...{ revision: rev, projection: next, diff: diffProjection(prev, next), events: [] },
        now: this.now,
      });
      await before(tx);
      return next.bookingId;
    });
  }

  /** The guest row a booking was made with. */
  rowOf(bookingId: string): Promise<string> {
    return this.run(async (tx) => {
      const [b] = await rawRows<{ id: string }>(
        tx,
        sql`select guest_id as id from booking where id = ${bookingId}`,
      );
      return b!.id;
    });
  }

  async personOf(bookingId: string): Promise<string> {
    const id = await this.rowOf(bookingId);
    return (await this.guests((g) => g.personOf(id)))!;
  }

  /** Name, address and number a booking was made with. */
  async bookedAs(bookingId: string) {
    const id = await this.rowOf(bookingId);
    const rows = await this.guests(async (g) => g.rowsOfPerson((await g.personOf(id))!));
    const { name, surname, email, phone, country, language } = rows.find((r) => r.id === id)!;
    return { name, surname, email, phone, country, language };
  }

  see(over: Partial<Parameters<DrizzleGuestRepository["list"]>[0]> = {}) {
    return this.guests((g) =>
      g.list({ today: this.today, pill: "all", order: "latest", limit: 500, ...over }),
    );
  }
}
