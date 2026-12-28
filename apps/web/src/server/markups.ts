import {
  isOta,
  keptShare,
  LocalDate,
  OTA_CHANNELS,
  type Markups,
  type OtaChannel,
} from "@pms/core";
import { DrizzleChannelMarkupRepository, type MarkupLink, type PlaceCharges } from "@pms/db";
import { askMarkup } from "@pms/jobs";
import type { ChannelAdds } from "@/components/fees/types";
import { container } from "./container";
import type { ActorCtx } from "./with-permission";

/**
 * What each channel adds to the calendar's prices (spec 06 §6.6), for the owner-operator and the
 * revenue manager (spec 02): the figure set here next to what the channel does with it, since a
 * markup nobody sent is worth nothing.
 */

/** With two connections to one channel the one that needs a look speaks for both. */
const WORST: readonly ChannelAdds["state"][] = ["refused", "own", "sending", "later", "same"];

const stateOf = (
  { reachable, asked }: MarkupLink,
  markupBps: number,
): Pick<ChannelAdds, "state" | "error" | "nowBps"> => {
  if (!reachable) return { state: "later", error: null, nowBps: null };
  // told another figure, or none at all: what is set here is not what guests pay there
  if (asked === null || asked.bps !== markupBps)
    return { state: "own", error: null, nowBps: asked && (asked.takenBps ?? 0) };
  return { state: asked.state, error: asked.error, nowBps: asked.takenBps ?? 0 };
};

export async function channelAdds(
  ctx: ActorCtx,
  today: string,
  places: readonly PlaceCharges[],
): Promise<(propertyId: string) => ChannelAdds[]> {
  const repo = new DrizzleChannelMarkupRepository(ctx.tx, ctx.orgId);
  const links = Object.groupBy(
    await repo.links(places.map((p) => p.propertyId)),
    (l) => `${l.propertyId}:${l.channel}`,
  );
  const sales = await repo.sales(LocalDate.parse(today).plusDays(-365).toString());
  const markups = new Map(places.map((p) => [p.propertyId, p.pricing.markupBps]));
  return (propertyId) =>
    OTA_CHANNELS.map((channel) => {
      const markupBps = markups.get(propertyId)?.[channel] ?? 0;
      const [state] = (links[`${propertyId}:${channel}`] ?? [])
        .map((l) => stateOf(l, markupBps))
        .sort((a, b) => WORST.indexOf(a.state) - WORST.indexOf(b.state));
      return {
        channel,
        markupBps,
        ...(state ?? { state: "off", error: null, nowBps: null }),
        keeps: keptShare(sales, propertyId, channel),
      };
    });
}

/**
 * Tell a place's channels what they add from now on: those whose figure changes, and those named
 * in `again`. Answers with the channels that are being told now.
 */
export async function tellMarkups(
  ctx: ActorCtx,
  links: readonly MarkupLink[],
  had: Markups,
  next: Markups,
  again: readonly OtaChannel[],
): Promise<OtaChannel[]> {
  const bps = (of: Markups, l: MarkupLink) => (isOta(l.channel) ? (of[l.channel] ?? 0) : 0);
  const due = links.filter(
    (l) => isOta(l.channel) && (bps(had, l) !== bps(next, l) || again.includes(l.channel)),
  );
  await askMarkup(await container(), ctx.tx, ctx.orgId, due, (l) => bps(next, l), ctx.userId);
  return due
    .filter((l) => l.reachable)
    .map((l) => l.channel)
    .filter(isOta);
}
