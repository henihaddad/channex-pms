import {
  byText,
  countsAs,
  differs,
  hourAt,
  Id,
  judge,
  LocalDate,
  type EntryKind,
  type JudgedEntry,
  type LinkContext,
} from "@pms/core";
import {
  DrizzleOperationsRepository,
  entriesOn,
  guestsElsewhere,
  linksInto,
  staysHere,
  writeJudged,
  type LinkToJudge,
  type Tx,
} from "@pms/db";

/** Nights from the first to the last, both included. */
interface Nights {
  from: string;
  to: string;
}
/** The nights a linked site sees as closed in our calendar. */
export type ClosedFor = (link: LinkToJudge, nights: Nights) => Promise<ReadonlySet<string>>;

/** The most nights a place keeps free around a stay: a range that near can mean something else now. */
const NEAR = 7;

const plus = (iso: string, days: number): string => LocalDate.parse(iso).plusDays(days).toString();
const later = (a: string, b: string): string => (a > b ? a : b);

/** What the other site's nights are held against: the stays here, and the nights that are full. */
export async function linkContext(
  tx: Tx,
  link: LinkToJudge,
  entries: ReadonlyArray<{
    from: string;
    to: string;
    kind: EntryKind;
    stayId?: string | null;
    settled?: boolean;
  }>,
  nowMs: number,
  closedFor: ClosedFor,
): Promise<LinkContext> {
  const { today } = hourAt(nowMs, link.timezone);
  const extent = (of: ReadonlyArray<{ from: string; to: string }>) => ({
    from: of.reduce((first, e) => (e.from < first ? e.from : first), of[0]!.from),
    to: of.reduce((last, e) => later(last, e.to), today),
  });
  // a guest says so; only a range without a word may be our own nights coming back
  const wordless = entries.filter((e) => e.kind !== "stay" && e.to > today);
  const theirs = entries.filter((e) => e.settled && (e.stayId ?? null) === null);
  return {
    today,
    now: new Date(nowMs).toISOString(),
    site: link.site,
    rooms: link.rooms,
    takeClosed: link.takeClosed,
    fetchedAt: link.fetchedAt,
    stays: await staysHere(tx, link.roomTypeId, today),
    elsewhere: theirs.length > 0 ? await guestsElsewhere(tx, link, extent(theirs)) : [],
    full:
      wordless.length > 0
        ? await closedFor(link, { from: today, to: plus(extent(wordless).to, -1) })
        : new Set(),
  };
}

/** Closes the nights an entry holds here, or opens those it no longer does. */
export async function holdNights(
  tx: Tx,
  orgId: string,
  link: Pick<LinkToJudge, "id" | "propertyId" | "roomTypeId">,
  e: Pick<JudgedEntry, "from" | "to" | "outcome" | "holds">,
  blockId: string | null,
  today: string,
): Promise<string | null> {
  const ops = new DrizzleOperationsRepository(tx, orgId);
  if (e.holds) {
    if (blockId !== null) return blockId;
    const id = Id.next();
    await ops.insertBlock({
      id,
      propertyId: link.propertyId,
      roomTypeId: link.roomTypeId,
      unitId: null,
      dateFrom: e.from,
      dateTo: e.to,
      reason: "calendar_link",
      reducesAvailability: true,
      calendarLinkId: link.id,
    });
    return id;
  }
  if (blockId === null) return null;
  // a stay here has these nights, those behind us too; otherwise they stay what they were
  if (e.outcome === "same") await ops.cancelBlock(blockId);
  else await ops.endBlock(blockId, today);
  return null;
}

/**
 * What the calendars of other sites say about some nights, judged again (spec 06 §6.7a, LINK-4). A
 * range means what it means only next to what is here: a stay the host typed in is the guest over
 * there, a cancelled one was the reason why the site had closed the nights. So everything that
 * counts the rooms of a listing asks this first, under the same lock. Returns the nights whose use
 * is different now.
 */
export async function judgeCalendars(
  tx: Tx,
  orgId: string,
  q: { roomTypeIds: readonly string[]; nowMs: number } & Nights,
  closedFor: ClosedFor,
): Promise<string[]> {
  const links = await linksInto(tx, q.roomTypeIds);
  if (links.length === 0) return [];
  const near = await entriesOn(
    tx,
    links.map((l) => l.id),
    { from: plus(q.from, -NEAR), to: plus(q.to, NEAR + 1) },
  );
  const now = new Date(q.nowMs).toISOString();
  const moved = new Set<string>();
  for (const link of links) {
    const { today } = hourAt(q.nowMs, link.timezone);
    const mine = near.filter((e) => e.linkId === link.id && e.to > today);
    if (mine.length === 0) continue;
    const ctx = await linkContext(tx, link, mine, q.nowMs, closedFor);
    for (const e of mine) {
      const is = judge(e, e, ctx);
      const from = later(e.from, today);
      const held = e.blockId !== null;
      if (!differs(is, e) && is.holds === held) continue;
      // the nights behind us were somebody else's until now
      const blockId = await holdNights(tx, orgId, link, { ...is, from }, e.blockId, today);
      await writeJudged(tx, e.id, is, blockId, now);
      if (is.holds !== held || countsAs(is.kind, is.outcome) !== countsAs(e.kind, e.outcome))
        for (let d = from; d < e.to; d = plus(d, 1)) moved.add(d);
    }
  }
  return [...moved].sort(byText);
}
