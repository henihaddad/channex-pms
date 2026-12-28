import {
  markupStanding,
  markupUnconfirmed,
  MAX_FEE_BPS,
  MAX_MARKUP_BPS,
  OTA_CHANNELS,
  type MarkupProblem,
  type MarkupStanding,
  type OtaChannel,
} from "@pms/core";
import { DrizzleChannelPriceRepository, type ChannelPriceConnection } from "@pms/db";
import { queueChannelPrices, takesPrices } from "@pms/jobs";
import { container } from "./container";
import { HttpProblem } from "./errors";
import type { ActorCtx } from "./with-permission";
import { portfolioToday } from "./today";

/**
 * Prices on each channel for the console and the API (spec 06 §6.6a; personas: the
 * owner-operator and the revenue manager). What a channel keeps is measured on the account's
 * own bookings, what is added is kept per listing, and what the page says stands on a channel
 * is what was sent there.
 */

/** How far back the bookings say what a channel keeps. */
const FEE_DAYS = 180;

const repo = (ctx: ActorCtx) => new DrizzleChannelPriceRepository(ctx.tx, ctx.orgId);

export interface ChannelPriceCell {
  connectionId: string;
  wantedBps: number;
  /** What the channel adds now; null while its price rule was never ours. */
  sentBps: number | null;
  sentAt: string | null;
  /** The day of it at the listing. */
  sentOn: string | null;
  standing: MarkupStanding;
  problem: Pick<MarkupProblem, "kind" | "message" | "at"> | null;
}

export interface ChannelPriceRow {
  id: string;
  title: string;
  city: string | null;
  currency: string;
  /** The middle price of the nights ahead; null without prices. */
  priceMinor: number | null;
  on: Partial<Record<OtaChannel, ChannelPriceCell>>;
}

export interface ChannelFeeRow {
  channel: OtaChannel;
  listings: number;
  /** What the channel kept on the account's own bookings. */
  measured: { bps: number; bookings: number } | null;
  /** What the host typed instead. */
  typedBps: number | null;
  /** The one that counts. */
  feeBps: number | null;
}

export interface ChannelPricesView {
  channels: ChannelFeeRow[];
  listings: ChannelPriceRow[];
  /** The day the measured fees go back to. */
  since: string;
}

const RANK = ["active", "paused", "error", "mapped", "testing", "draft"];
const rank = (c: ChannelPriceConnection) => {
  const at = RANK.indexOf(c.state);
  return at === -1 ? RANK.length : at;
};

/** One connection per listing and channel: the one that sells, where there are several. */
function bestOf(connections: readonly ChannelPriceConnection[]) {
  const best = new Map<string, ChannelPriceConnection>();
  for (const c of connections) {
    const key = `${c.propertyId}:${c.channel}`;
    const held = best.get(key);
    if (!held || rank(c) < rank(held)) best.set(key, c);
  }
  return best;
}

const cellOf = (c: ChannelPriceConnection): ChannelPriceCell => ({
  connectionId: c.id,
  wantedBps: c.wantedBps,
  sentBps: c.sentBps,
  sentAt: c.sentAt,
  sentOn: c.sentOn,
  standing: markupStanding(c, c.problem, takesPrices(c)),
  problem: c.problem
    ? { kind: c.problem.kind, message: c.problem.message, at: c.problem.at }
    : null,
});

export async function channelPricesView(
  ctx: ActorCtx,
  only: { propertyId?: string } = {},
): Promise<ChannelPricesView> {
  const day = await portfolioToday(ctx);
  const today = day.toString();
  const since = day.minusDays(FEE_DAYS).toString();
  const r = repo(ctx);
  const connections = await r.connections(only);
  const listings = (await r.listings(today)).filter(
    (l) => !only.propertyId || l.propertyId === only.propertyId,
  );
  const measured = new Map((await r.measuredFees(since)).map((m) => [m.channel, m]));
  const typed = await r.typedFees();

  const best = bestOf(connections);
  const rows = listings.map((l): ChannelPriceRow => {
    const on: ChannelPriceRow["on"] = {};
    for (const channel of OTA_CHANNELS) {
      const c = best.get(`${l.propertyId}:${channel}`);
      if (c) on[channel] = cellOf(c);
    }
    return {
      id: l.propertyId,
      title: l.title,
      city: l.city,
      currency: l.currency,
      priceMinor: l.priceMinor,
      on,
    };
  });
  return {
    since,
    listings: rows,
    channels: OTA_CHANNELS.flatMap((channel) => {
      const count = rows.filter((row) => row.on[channel]).length;
      if (count === 0) return [];
      const m = measured.get(channel) ?? null;
      const own = typed[channel] ?? null;
      return [
        {
          channel,
          listings: count,
          measured: m ? { bps: m.bps, bookings: m.bookings } : null,
          typedBps: own,
          feeBps: own ?? m?.bps ?? null,
        },
      ];
    }),
  };
}

/** One listing's prices per connected channel, for the pages about that listing. */
export async function listingChannelPrices(
  ctx: ActorCtx,
  propertyId: string,
): Promise<Array<{ channel: OtaChannel; cell: ChannelPriceCell }>> {
  const best = bestOf(await repo(ctx).connections({ propertyId }));
  return OTA_CHANNELS.flatMap((channel) => {
    const c = best.get(`${propertyId}:${channel}`);
    return c ? [{ channel, cell: cellOf(c) }] : [];
  });
}

export interface ChannelPriceChanges {
  /** What a channel keeps: typed by the host, or null to go by the bookings again. */
  fees: Array<{ channel: OtaChannel; bps: number | null }>;
  markups: Array<{ propertyId: string; channel: OtaChannel; bps: number }>;
}

/**
 * Keep the numbers and ask for them to be sent. A number that stands already is not sent
 * again, except one that was saved before prices could be sent: saving it is the host's word.
 */
export async function saveChannelPrices(
  ctx: ActorCtx,
  changes: ChannelPriceChanges,
): Promise<{ sending: number }> {
  const bad =
    changes.markups.some((m) => m.bps < 0 || m.bps > MAX_MARKUP_BPS) ||
    changes.fees.some((f) => f.bps !== null && (f.bps < 0 || f.bps > MAX_FEE_BPS));
  if (bad)
    throw new HttpProblem(
      422,
      "out_of_range",
      `a markup is between 0 and ${String(MAX_MARKUP_BPS)} basis points, a fee between 0 and ${String(MAX_FEE_BPS)}`,
    );
  const r = repo(ctx);
  for (const f of changes.fees) await r.saveTypedFee(f.channel, f.bps);
  if (changes.markups.length === 0) return { sending: 0 };
  const connections = await r.connections();
  const due = changes.markups.filter((m) => {
    const own = connections.filter((c) => c.propertyId === m.propertyId && c.channel === m.channel);
    if (own.length === 0)
      throw new HttpProblem(404, "not_connected", "this listing is not connected to that channel");
    return own.some((c) => c.wantedBps !== m.bps || markupUnconfirmed(c));
  });
  if (due.length === 0) return { sending: 0 };
  await r.setMarkups(due);
  const { clock } = await container();
  // one nudge for all of them: the job looks at the whole account
  await queueChannelPrices(ctx.tx, ctx.orgId, due[0]!.propertyId, clock.now().epochMilliseconds);
  return { sending: due.length };
}

/** After a refusal: the host changed something on the channel's side and wants it tried again. */
export async function retryChannelPrice(
  ctx: ActorCtx,
  at: { propertyId: string; channel: OtaChannel },
): Promise<void> {
  const r = repo(ctx);
  const refused = (await r.connections({ propertyId: at.propertyId })).filter(
    (c) => c.channel === at.channel && c.problem !== null,
  );
  if (refused.length === 0) return;
  for (const c of refused) await r.markProblem(c.id, null);
  const { clock } = await container();
  await queueChannelPrices(ctx.tx, ctx.orgId, at.propertyId, clock.now().epochMilliseconds);
}
