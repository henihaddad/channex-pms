import {
  DrizzlePropertyRepository,
  DrizzleReservationRepository,
  GuestStory,
  type GuestListRow,
  type ReservationRow,
} from "@pms/db";
import { container } from "./container";
import { guestsOf } from "./guests";
import { portfolioDay } from "./portfolio-day";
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
  mayBook: boolean;
}

/** Guests by name, address, number or booking code, what they booked, and properties by title. */
export async function findAnything(ctx: ActorCtx, typed: string): Promise<Found> {
  const { today } = await portfolioDay(ctx);
  const mayBook = ctx.can("booking:create");
  const q = typed.trim().slice(0, 100);
  if (q.length < 2)
    return { today, guests: [], reservations: [], properties: [], conversation: null, mayBook };
  const { crypto } = await container();
  const repo = await guestsOf(ctx);
  // every name is opened once, for the guests and for what they booked
  const people = await repo.matching(q, ctx.can("booking:read_pii"));
  const guests = await repo.latest(people, { today, limit: GUESTS });
  const stays = new DrizzleReservationRepository(ctx.tx, ctx.orgId, crypto);
  const { rows: reservations } = await stays.list({ q, people, limit: RESERVATIONS }, today);
  const words = q.toLowerCase().split(/\s+/);
  const properties = (await new DrizzlePropertyRepository(ctx.tx, ctx.orgId).list())
    .filter((p) => words.some((w) => w.length > 1 && p.title.toLowerCase().includes(w)))
    .slice(0, PROPERTIES);
  const [first] = guests;
  const talks =
    first && ctx.can("message:read") ? await new GuestStory(ctx.tx, first.id).talks() : [];
  const conversation = talks[0]?.threadId ?? null;
  return { today, guests, reservations, properties, conversation, mayBook };
}
