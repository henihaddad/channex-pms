import {
  DrizzlePropertyRepository,
  DrizzleReservationRepository,
  GuestStory,
  inTurn,
  type GuestListRow,
  type ReservationRow,
} from "@pms/db";
import { container } from "./container";
import { guestsOf, mayBookAgain, searchReach } from "./guests";
import { portfolioToday } from "./portfolio-day";
import type { ActorCtx } from "./with-permission";

const GUESTS = 3;
const RESERVATIONS = 6;
const PROPERTIES = 5;

/** What ⌘K finds for something typed. */
export interface Found {
  today: string;
  guests: GuestListRow[];
  reservations: ReservationRow[];
  properties: Array<{ id: string; title: string; state: string }>;
  /** The latest conversation with the first guest, for somebody who may read it. */
  conversation: string | null;
  mayBookAgain: boolean;
}

/** Guests by name, address, number or booking code, what they booked, and properties by title. */
export async function findAnything(ctx: ActorCtx, typed: string): Promise<Found> {
  const today = await portfolioToday(ctx);
  const may = { mayBookAgain: mayBookAgain(ctx) };
  const q = typed.trim().slice(0, 100);
  if (q.length < 2)
    return { today, guests: [], reservations: [], properties: [], conversation: null, ...may };
  const { crypto } = await container();
  const people = await guestsOf(ctx);
  // every name is opened once, for the guests and for what they booked
  const found = await people.matching(q, searchReach(ctx, q));
  const [guests, stays, places] = await inTurn([
    () => people.latest(found, { today, limit: GUESTS }),
    () =>
      new DrizzleReservationRepository(ctx.tx, ctx.orgId, crypto).list(
        { q, people: found, limit: RESERVATIONS },
        today,
      ),
    () => new DrizzlePropertyRepository(ctx.tx, ctx.orgId).list(),
  ]);
  const words = q.toLowerCase().split(/\s+/);
  const properties = places
    .filter((p) => words.some((w) => w.length > 1 && p.title.toLowerCase().includes(w)))
    .slice(0, PROPERTIES);
  const [first] = guests;
  const talks =
    first && ctx.can("message:read") ? await new GuestStory(ctx.tx, first.id).talks() : [];
  const conversation = talks[0]?.threadId ?? null;
  return { today, guests, reservations: stays.rows, properties, conversation, ...may };
}
