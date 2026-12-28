import { LocalDate } from "@pms/core";
import {
  DrizzleOwnerHomesRepository,
  type HomeClosure,
  type HomeStay,
  type OwnerHome,
  type OwnerMonthFigures,
} from "@pms/db";
import { bookOwnerStay, giveOwnerStayBack } from "@pms/jobs";
import { container } from "./container";
import { notifyManager, owners, portalOwner } from "./owners";
import type { ActorCtx } from "./with-permission";

/** What an owner sees and does in their portal (spec 17 §17.5; persona: the owner). */

const plus = (iso: string, days: number) => LocalDate.parse(iso).plusDays(days).toString();
const monthAfter = (first: string, n: number): string => {
  const d = new Date(`${first}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 10);
};

export const ownerHomes = (ctx: ActorCtx) => new DrizzleOwnerHomesRepository(ctx.tx, ctx.orgId);

/** Whether a stay or closed nights are in this home; without a room yet they can only be in the only one. */
const isIn = (x: { propertyId: string; unitId: string | null }, h: OwnerHome): boolean =>
  x.propertyId === h.propertyId && (x.unitId === null ? h.only : x.unitId === h.unitId);

/** The owner's own day: the one at the first of their homes (spec 11 §11.5). */
export const ownersDay = async (homes: readonly OwnerHome[]): Promise<string> =>
  (await container()).clock.today(homes[0]?.timezone ?? "UTC").toString();

/** Homes that are still theirs on a day: a stay can be booked and a problem reported there. */
export const stillTheirs = (homes: readonly OwnerHome[], today: string): OwnerHome[] =>
  homes.filter((h) => h.until === null || h.until > today);

/** What the agreement in force says about the owner's own nights, and how many there are this year. */
export interface OwnNights {
  nightlyMinor: number | null;
  allowance: number | null;
  currency: string;
  used: number;
  year: number;
}

export interface OwnerMonthView {
  homes: OwnerHome[];
  home: OwnerHome | null;
  /** The first day of the month shown. */
  first: string;
  today: string;
  /** From the month before to the month after, for a stay picked across the turn of a month. */
  stays: HomeStay[];
  closures: HomeClosure[];
  /** Nights on which the home is taken without a stay or closure of its own: with the rest of the house. */
  elsewhere: string[];
  own: OwnNights | null;
}

/** One home, one month: the one asked for, or the home where somebody is or comes next. */
export async function ownerMonth(
  ctx: ActorCtx,
  q: { home?: string; month?: string },
): Promise<OwnerMonthView> {
  const [owner, repo, c] = [await portalOwner(ctx), ownerHomes(ctx), await container()];
  const homes = await repo.homes(owner.id);
  const day = await ownersDay(homes);
  let home = homes.find((h) => h.id === q.home) ?? null;
  if (!home && homes.length > 1) {
    const next = (await repo.stays(owner.id, { from: day, to: plus(day, 120) })).find(
      (s) => !s.cancelled,
    );
    home = (next && homes.find((h) => isIn(next, h))) ?? null;
  }
  home ??= homes[0] ?? null;
  const today = home ? c.clock.today(home.timezone).toString() : day;
  const month = /^\d{4}-(?:0[1-9]|1[0-2])$/.test(q.month ?? "") ? q.month! : today.slice(0, 7);
  const first = `${month}-01`;
  if (!home)
    return { homes, home, first, today, stays: [], closures: [], elsewhere: [], own: null };
  const near = { from: monthAfter(first, -1), to: monthAfter(first, 2) };
  const here = home;
  const stays = (await repo.stays(owner.id, near)).filter((s) => isIn(s, here));
  const closures = (await repo.closures(owner.id, near)).filter((x) => isIn(x, here));
  const taken = (d: string) =>
    stays.some((s) => !s.cancelled && s.from <= d && d < s.to) ||
    closures.some((x) => x.from <= d && d < x.to);
  const full = home.alone
    ? await repo.soldOut(home.roomTypeId, {
        from: near.from < today ? today : near.from,
        to: near.to,
      })
    : [];
  return {
    homes,
    home,
    first,
    today,
    stays,
    closures,
    elsewhere: full.filter((d) => !taken(d)),
    own: await ownNights(ctx, owner.id, home, Number(month.slice(0, 4)), today),
  };
}

async function ownNights(
  ctx: ActorCtx,
  ownerId: string,
  home: OwnerHome,
  year: number,
  today: string,
): Promise<OwnNights | null> {
  const now = (await (await owners(ctx)).listAgreements({ ownerId })).find(
    (a) =>
      a.propertyId === home.propertyId &&
      a.effectiveFrom <= today &&
      (a.effectiveTo === null || a.effectiveTo > today) &&
      (!a.unitIds || (home.unitId !== null && a.unitIds.includes(home.unitId))),
  );
  if (!now) return null;
  return {
    nightlyMinor: now.ownerStays.kind === "free" ? null : now.ownerStays.nightlyMinor,
    allowance: now.ownerStayAllowanceNights,
    currency: now.currency,
    used: await ownerHomes(ctx).ownNights(ownerId, home.propertyId, year),
    year,
  };
}

/** Their homes with every stay and closed night of the next days, for the front page. */
export interface OwnerAhead {
  homes: Array<OwnerHome & { booked: string[]; closed: string[] }>;
  upcoming: HomeStay[];
  figures: OwnerMonthFigures;
  /** What the draft of this month's statement comes to, once there is one. */
  drafted: Array<{ currency: string; minor: number }>;
  /** The first day of this month. */
  month: string;
  /** The nights ahead, today first. */
  nights: string[];
}

export async function ownerAhead(ctx: ActorCtx, days: number): Promise<OwnerAhead> {
  const [owner, repo] = [await portalOwner(ctx), ownerHomes(ctx)];
  const homes = await repo.homes(owner.id);
  const today = await ownersDay(homes);
  const range = { from: today, to: plus(today, days) };
  const nights = Array.from({ length: days }, (_, i) => plus(today, i));
  const stays = (await repo.stays(owner.id, range)).filter((s) => !s.cancelled);
  const closures = await repo.closures(owner.id, range);
  const theirs = stillTheirs(homes, today);
  // one after the other: they share the connection of the transaction
  const full = new Map<string, string[]>();
  for (const h of theirs) if (h.alone) full.set(h.id, await repo.soldOut(h.roomTypeId, range));
  const month = `${today.slice(0, 7)}-01`;
  const drafts = await (await owners(ctx)).statements({ ownerId: owner.id, state: "draft" });
  const on = (all: Array<{ from: string; to: string }>) =>
    nights.filter((d) => all.some((x) => x.from <= d && d < x.to));
  return {
    homes: theirs.map((h) => {
      const booked = on(stays.filter((s) => isIn(s, h)));
      const shut = new Set([...on(closures.filter((x) => isIn(x, h))), ...(full.get(h.id) ?? [])]);
      // a floor nobody can book because the whole house is let is not free either
      return { ...h, booked, closed: nights.filter((d) => shut.has(d) && !booked.includes(d)) };
    }),
    upcoming: stays.filter((s) => s.to > today),
    figures: await repo.figures(owner.id, { from: month, to: monthAfter(month, 1) }),
    drafted: drafts
      .filter((d) => d.periodFrom === month)
      .map((d) => ({ currency: d.currency, minor: Number(d.totals.netDue ?? 0) })),
    month,
    nights,
  };
}

/** The home a form names, as long as it is theirs today. */
async function homeOf(ctx: ActorCtx, ownerId: string, id: string, propertyId: string) {
  const c = await container();
  const home = (await ownerHomes(ctx).homes(ownerId)).find(
    (h) => h.id === id && h.propertyId === propertyId,
  );
  const today = c.clock.today(home?.timezone ?? "UTC").toString();
  return home && stillTheirs([home], today).length > 0 ? { home, today } : null;
}

export type StayRefused = "dates" | "home" | "taken";

/** PORT-3: nights the owner keeps for themselves, from the first to the last one. */
export async function keepNights(
  ctx: ActorCtx,
  q: { home: string; propertyId: string; from: string; lastNight: string; note: string },
): Promise<{ ok: true } | { refused: StayRefused }> {
  const [owner, c] = [await portalOwner(ctx), await container()];
  const at = await homeOf(ctx, owner.id, q.home, q.propertyId);
  if (!at) return { refused: "home" };
  if (q.from < at.today || q.lastNight < q.from) return { refused: "dates" };
  const to = plus(q.lastNight, 1);
  // nights on which it will be somebody else's are not theirs to keep
  if (at.home.until !== null && to > at.home.until) return { refused: "home" };
  const kept = await bookOwnerStay(ctx.tx, ctx.orgId, {
    ownerId: owner.id,
    home: at.home,
    from: q.from,
    to,
    note: q.note || `Owner stay: ${owner.name}`,
    by: ctx.userId,
    nowMs: c.clock.now().epochMilliseconds,
  });
  if (kept === "taken") return { refused: "taken" };
  await notifyManager(ctx, {
    kind: "owner_stay",
    text: `${owner.name} blocked ${q.from} → ${to}`,
    propertyId: q.propertyId,
    params: { owner: owner.name, from: q.from, to },
    path: `/calendar?propertyId=${q.propertyId}&from=${q.from}`,
  });
  return { ok: true };
}

/** Nights of their own go back on sale: all of them, or those still to come once they have arrived. */
export async function giveNightsBack(
  ctx: ActorCtx,
  q: { id: string; propertyId: string },
): Promise<boolean> {
  const [owner, c] = [await portalOwner(ctx), await container()];
  const zone = (await ownerHomes(ctx).homes(owner.id)).find((h) => h.propertyId === q.propertyId);
  const back = await giveOwnerStayBack(ctx.tx, ctx.orgId, {
    ownerId: owner.id,
    ...q,
    today: c.clock.today(zone?.timezone ?? "UTC").toString(),
    nowMs: c.clock.now().epochMilliseconds,
  });
  if (!back) return false;
  await notifyManager(ctx, {
    kind: "owner_stay_back",
    text: `${owner.name} gave back ${back.from} → ${back.to}`,
    propertyId: q.propertyId,
    params: { owner: owner.name, from: back.from, to: back.to },
    path: `/calendar?propertyId=${q.propertyId}&from=${back.from}`,
  });
  return true;
}
