import {
  CODE_DIGITS,
  codeProblem,
  fieldsOf,
  GUEST_LANGUAGES,
  shiftDate,
  tidyTexts,
  type Opens,
  type Setter,
  type Way,
} from "@pms/core";
import {
  DrizzleAccessRepository,
  DrizzleJourneyRepository,
  DrizzleRoomsRepository,
  type CodeHolder,
  type CodeMark,
  type CodeToDo,
  type KeptWay,
  type PlaceToEnter,
  type UnsaidPlace,
  type WayToSave,
} from "@pms/db";
import { planAccess, replaceCode, type AccessDeps, type OwnCode } from "@pms/jobs";
import { container } from "./container";
import { badRequest, notFound } from "./errors";
import { rightsOf } from "./rights";
import type { ActorCtx } from "./with-permission";

/**
 * How guests get in (spec 08 §8.4a): said once for each place, on one page for all of them, with
 * what the doors still have to learn. Personas: the property manager and the operations coordinator.
 */

/** A way in as the page shows it; its code stays covered. */
export interface ShownWay extends Omit<KeptWay, "propertyId"> {
  /** How many guests were told the code it has now. */
  told: number;
}
export interface PlaceWays extends Omit<PlaceToEnter, "rooms"> {
  /** Null while nobody has said how guests get in. */
  own: ShownWay | null;
  rooms: Array<{ unitId: string; name: string; way: ShownWay | null }>;
}

/** The message that tells guests their code. */
export interface Teller {
  id: string;
  name: string;
  enabled: boolean;
  /** It goes out again to whoever has another code since. */
  again: boolean;
}
export interface GettingInPage {
  places: PlaceWays[];
  /** What the doors have to learn in the next two weeks, and what they still know for nothing. */
  toSet: CodeToDo[];
  toTakeOff: CodeToDo[];
  teller: Teller | null;
  may: { change: boolean; messages: boolean };
}

/** What a host says about one door. */
export interface WaySaid {
  way: Way;
  opens: Opens;
  /** A new code for everybody; null keeps the one there is. */
  code: string | null;
  digits: number;
  setter: Setter;
  notes: Record<string, string>;
  mainLocale: string;
  staffNote: string | null;
}
export interface WaysChange {
  propertyId: string;
  /** Null: nobody says any more how guests get in. */
  own: WaySaid | null;
  /** The rooms with a code of their own; the others have none. */
  rooms: Array<WaySaid & { unitId: string }>;
}

/** So far ahead somebody is asked to put a code on a door. */
const SOON_MS = 14 * 86_400_000;

async function deps(): Promise<AccessDeps & { nowMs: number; nowIso: string }> {
  const { clock, crypto } = await container();
  const nowMs = clock.now().epochMilliseconds;
  return { clock, crypto, nowMs, nowIso: new Date(nowMs).toISOString() };
}
const access = async (ctx: ActorCtx): Promise<DrizzleAccessRepository> =>
  new DrizzleAccessRepository(ctx.tx, ctx.orgId, (await container()).crypto);

/** The message with the code in it that is on, else one that is not. */
async function tellerOf(ctx: ActorCtx): Promise<Teller | null> {
  const { crypto } = await container();
  const all = await new DrizzleJourneyRepository(ctx.tx, ctx.orgId, crypto).messages();
  const says = all.filter((m) =>
    Object.values(m.texts).some((text) => fieldsOf(text).some((f) => f.name === "access.code")),
  );
  const m = says.find((x) => x.enabled) ?? says[0];
  return m
    ? { id: m.id, name: m.name, enabled: m.enabled, again: m.trigger === "access_window" }
    : null;
}

export async function gettingInPage(ctx: ActorCtx): Promise<GettingInPage> {
  const may = await rightsOf(ctx);
  const repo = await access(ctx);
  const { nowMs, nowIso } = await deps();
  const places = await repo.places();
  const told = await repo.toldSince();
  const ways = new Map<string, Map<string | null, ShownWay>>();
  for (const { propertyId, ...w } of await repo.ways()) {
    const of = ways.get(propertyId) ?? new Map<string | null, ShownWay>();
    ways.set(propertyId, of.set(w.unitId, { ...w, told: told.get(w.id) ?? 0 }));
  }
  return {
    places: places.map(({ rooms, ...p }) => ({
      ...p,
      own: ways.get(p.id)?.get(null) ?? null,
      rooms: rooms.map((r) => ({ ...r, way: ways.get(p.id)?.get(r.unitId) ?? null })),
    })),
    toSet: await repo.toSet({ nowIso, untilIso: new Date(nowMs + SOON_MS).toISOString() }),
    toTakeOff: await repo.toTakeOff(nowIso),
    teller: await tellerOf(ctx),
    may: { change: may("access_credential:issue"), messages: may("automation:manage") },
  };
}

/** What the doors want from the office in the coming days, for Today (TOD-1). */
export interface DoorsNeed {
  /** Codes to put on a door; the ones a clean still to come sets are not here. */
  toSet: CodeToDo[];
  /** Codes that still open a door for nobody. */
  toTakeOff: CodeToDo[];
  /** Places somebody comes to, and nobody has said how. */
  unsaid: UnsaidPlace[];
}
const NEXT_DAYS = 2;

export async function doorsNeed(ctx: ActorCtx, today: string): Promise<DoorsNeed | null> {
  const repo = await access(ctx);
  const { nowMs, nowIso } = await deps();
  const untilIso = new Date(nowMs + (NEXT_DAYS + 1) * 86_400_000).toISOString();
  const need = {
    toSet: (await repo.toSet({ nowIso, untilIso })).filter((c) => !c.byCleaner),
    toTakeOff: await repo.toTakeOff(nowIso),
    unsaid: await repo.unsaid(today, shiftDate(today, NEXT_DAYS)),
  };
  return need.toSet.length + need.toTakeOff.length + need.unsaid.length > 0 ? need : null;
}

const LANGUAGES: ReadonlySet<string> = new Set(GUEST_LANGUAGES);

/** What was said, as it is kept; refused when it leaves a guest in front of a closed door. */
function keptOf(
  said: WaySaid,
  at: { unitId: string | null; shared: boolean; had: boolean },
): WayToSave {
  const notes = Object.fromEntries(
    Object.entries(tidyTexts(said.notes)).filter(([l]) => LANGUAGES.has(l)),
  );
  const code = said.way === "fixed" ? (said.code?.trim() ?? null) : null;
  if (code !== null && codeProblem(code)) throw badRequest("The code cannot be used");
  if (said.way === "fixed" && code === null && !at.had) throw badRequest("The code is missing");
  if (said.way === "met" && Object.keys(notes).length === 0)
    throw badRequest("Say who lets guests in, and where");
  const written = Object.keys(notes);
  return {
    unitId: at.unitId,
    way: said.way,
    opens: said.opens,
    code,
    digits: Math.min(CODE_DIGITS.max, Math.max(CODE_DIGITS.min, said.digits)),
    // guests of several rooms pass the front door at once: it has to know all their codes
    setter: at.shared ? "office" : said.setter,
    notes,
    mainLocale: written.includes(said.mainLocale)
      ? said.mainLocale
      : (written[0] ?? said.mainLocale),
    staffNote: said.staffNote?.trim() || null,
  };
}

/**
 * How guests get into these places from now on. Every stay to come has its codes at once; guests
 * who were told another one are told again by the message that has the code in it.
 */
export async function saveWays(ctx: ActorCtx, changes: readonly WaysChange[]): Promise<void> {
  const d = await deps();
  const repo = await access(ctx);
  for (const { propertyId, own, rooms } of changes) {
    const [place] = await repo.places(propertyId);
    if (!place) throw notFound();
    const known = new Set(place.rooms.map((r) => r.unitId));
    if (rooms.some((r) => !known.has(r.unitId))) throw notFound();
    await new DrizzleRoomsRepository(ctx.tx).lockProperty(propertyId);
    const had = new Set(
      (await repo.ways([propertyId])).flatMap((w) => (w.codeMasked ? [w.unitId] : [])),
    );
    const said = own
      ? [
          keptOf(own, { unitId: null, shared: known.size > 0, had: had.has(null) }),
          ...rooms.map((r) =>
            keptOf(r, { unitId: r.unitId, shared: false, had: had.has(r.unitId) }),
          ),
        ]
      : [];
    await repo.saveWays(propertyId, said, d.nowIso);
    await planAccess(d, ctx.tx, ctx.orgId, { propertyId });
  }
}

/** Who was told a code of this place and can still use it. */
export async function codeHolders(ctx: ActorCtx, propertyId: string): Promise<CodeHolder[]> {
  return (await access(ctx)).holders(propertyId, (await deps()).nowIso);
}

/** The code of a place or of a room, for somebody who asked to see it. */
export async function placeCode(
  ctx: ActorCtx,
  i: { propertyId: string; wayId: string },
): Promise<string> {
  const c = await (await access(ctx)).codeOfWay(i.wayId);
  if (!c || c.propertyId !== i.propertyId) throw notFound();
  return c.code;
}

interface AtDoor {
  propertyId: string;
  codeId: string;
}
/** The code is one of this place's guests, or there is none by that id. */
async function codeHere(ctx: ActorCtx, i: AtDoor): Promise<{ code: string; bookingId: string }> {
  const c = await (await access(ctx)).codeOf(i.codeId);
  if (!c || c.propertyId !== i.propertyId) throw notFound();
  return c;
}

export const guestCode = async (ctx: ActorCtx, i: AtDoor): Promise<string> =>
  (await codeHere(ctx, i)).code;

/** Somebody has put it on the door; answers what to give back for the undo. */
export async function codeIsOn(
  ctx: ActorCtx,
  i: AtDoor,
): Promise<{ bookingId: string; was: CodeMark | null }> {
  const { bookingId } = await codeHere(ctx, i);
  return { bookingId, was: await (await access(ctx)).markSet(i.codeId, (await deps()).nowIso) };
}

export async function codeIsNotOn(
  ctx: ActorCtx,
  i: { propertyId: string; was: CodeMark },
): Promise<string> {
  const { bookingId } = await codeHere(ctx, { propertyId: i.propertyId, codeId: i.was.id });
  await (await access(ctx)).unmarkSet(i.was);
  return bookingId;
}

/** A code nobody may use any more is off the door, or is not after all. */
export async function codeIsOff(ctx: ActorCtx, i: AtDoor & { off: boolean }): Promise<string> {
  const { bookingId } = await codeHere(ctx, i);
  await (await access(ctx)).markRemoved(i.codeId, i.off ? (await deps()).nowIso : null);
  return bookingId;
}

/** Another code for one door of one guest: typed for them, or what everybody there gets. */
export async function anotherCode(
  ctx: ActorCtx,
  i: { propertyId: string; bookingId: string; unitId: string | null; own: OwnCode | null },
): Promise<boolean> {
  const { own, ...at } = i;
  if (own && codeProblem(own.code)) throw badRequest("The code cannot be used");
  return replaceCode(await deps(), ctx.tx, ctx.orgId, at, own && { ...own, by: ctx.userId });
}
