import { cellChange, putBack, stillSo, takeBack, type CellChange } from "@pms/core";
import {
  DrizzlePriceHistoryRepository,
  DrizzlePropertyRepository,
  type NightChangeRow,
  type NightDetails,
} from "@pms/db";
import { applyCellEdits } from "./ari";
import { forbidden, HttpProblem } from "./errors";
import { listingToday } from "./portfolio-day";
import type { ActorCtx } from "./with-permission";

/**
 * Who or what changed the price of a night, and the way back (spec 06 CAL-8). A price that several
 * people and the product itself may set is only trusted when it can say why it moved, and be put
 * back with one press.
 */
export interface NightChangeView extends NightChangeRow {
  /** This night says something else than it did before the change, and can go back to it. */
  canPutBack: boolean;
  /** Other nights of the same write that still say what it made of them: they can go back as well. */
  others: number;
}

/** Prices and stay rules are two rights, and one change may have moved both. */
function mayWrite(ctx: ActorCtx, propertyId: string, values: object): boolean {
  const on = { kind: "property", id: propertyId } as const;
  const rules = Object.keys(values).some((f) => f !== "rate" && f !== "rates");
  return ctx.can("ari:update_rate", on) && (!rules || ctx.can("ari:update_restriction", on));
}

/** The changes of a night, each with what one press could put back of it. */
export async function waysBack(ctx: ActorCtx, night: NightDetails): Promise<NightChangeView[]> {
  const today = await listingToday(ctx, night.propertyId);
  // a rate that follows another is put back there, and a night that is over was sold as it stands
  const open = night.follows === null && night.date >= today;
  const wide = night.history.filter(
    (h) => open && h.nightCount > 1 && stillSo(h.change, night.values),
  );
  const writes = await new DrizzlePriceHistoryRepository(ctx.tx, ctx.orgId).writes(
    wide.map((h) => h.id),
  );
  const nights = writes.flatMap((w) => Object.keys(w.nights)).sort();
  const cells =
    nights.length === 0
      ? []
      : await new DrizzlePropertyRepository(ctx.tx, ctx.orgId).rateCells(
          night.ratePlanId,
          nights[0],
          nights.at(-1),
        );
  const now = new Map(cells.map((c) => [c.date, c.values]));
  const others = new Map(
    writes.map((w) => [
      w.id,
      takeBack(w.nights, now, today).nights.filter((n) => n.date !== night.date).length,
    ]),
  );
  return night.history.map((h) => ({
    ...h,
    canPutBack:
      open && mayWrite(ctx, night.propertyId, h.change) && putBack(h.change, night.values) !== null,
    others: others.get(h.id) ?? 0,
  }));
}

export interface PutBackInput {
  propertyId: string;
  changeId: string;
  /** This night alone, whatever has been done to it since; without it, the whole change. */
  night?: string | undefined;
  /** The state of that night the person was looking at (CAL-5). */
  version?: number | undefined;
}

export interface PutBackResult {
  ratePlanId: string;
  /** The nights that go back, with what each value is until then and what it becomes. */
  nights: Array<{ date: string; change: CellChange }>;
  /** Nights of the change that stay: somebody has decided about them since. */
  kept: number;
  /** Nights of the change that are over. */
  over: number;
  undoId: string | null;
}

/**
 * One change taken back, through the calendar's ordinary edit: it is sent, written down and can be
 * undone like any other. Unless `write` is set nothing happens, and the answer says what would.
 */
export async function putPricesBack(
  ctx: ActorCtx,
  i: PutBackInput,
  write: boolean,
): Promise<PutBackResult> {
  const [change] = await new DrizzlePriceHistoryRepository(ctx.tx, ctx.orgId).writes([i.changeId]);
  if (change?.propertyId !== i.propertyId || (i.night && !change.nights[i.night]))
    throw new HttpProblem(
      404,
      "not_found",
      "No such change",
      "Use a changeId from explain_price, and a night that it changed",
    );
  const { ratePlanId, follows } = change;
  if (follows !== null)
    throw new HttpProblem(
      422,
      "follows_another",
      "This rate follows another one",
      `Its prices come from "${follows}": put the change back there`,
    );
  const dates = i.night ? [i.night] : Object.keys(change.nights);
  const held = await new DrizzlePropertyRepository(ctx.tx, ctx.orgId).holdNights(
    i.propertyId,
    dates.map((date) => ({ ratePlanId, date })),
  );
  const now = new Map(dates.map((date) => [date, held.get(`${ratePlanId}|${date}`) ?? {}]));
  const today = await listingToday(ctx, i.propertyId);
  const { nights, kept, over } = takeBack(change.nights, now, today, i.night);
  if (nights.some((n) => !mayWrite(ctx, i.propertyId, n.values)))
    throw forbidden("ari:update_restriction", "This change moved stay rules as well");
  const back = nights.flatMap(({ date, values }) => {
    const change = cellChange(now.get(date) ?? {}, { ...now.get(date), ...values });
    return change ? [{ date, change }] : [];
  });
  if (!write || nights.length === 0) return { ratePlanId, nights: back, kept, over, undoId: null };
  const { undoId } = await applyCellEdits(
    ctx,
    i.propertyId,
    nights.map((n) => ({
      ...n,
      ratePlanId,
      ...(i.night && i.version !== undefined ? { expectedVersion: i.version } : {}),
    })),
    "put_back",
  );
  if (undoId === null)
    throw new HttpProblem(
      409,
      "changed_since",
      "This night has just been changed",
      "Somebody else changed it in the meantime: read it again with explain_price",
    );
  return { ratePlanId, nights: back, kept, over, undoId };
}
