import { median } from "../analytics/kpis.js";
import { channelKey, OTA_CHANNELS, type OtaChannel } from "../pricing/defaults.js";
import type { Opportunity } from "./types.js";

export interface ChannelListing {
  propertyId: string;
  currency: string;
  /** Every channel it is connected to; `works` is false for a connection that is off or broken. */
  connections: ReadonlyArray<{ channel: string; works: boolean }>;
  /** Room revenue per channel over `months`, minor units. */
  revenue: ReadonlyArray<{ channel: string; minor: number }>;
}

/**
 * Channels most of the organization's other listings earn on and this one is not on. The amount is
 * per month: the middle of what the others make there. A connection that is off or broken is not
 * missing, it has an alert of its own (spec 11 §11.4).
 */
export function channelOpportunities(
  listings: readonly ChannelListing[],
  months: number,
): Opportunity[] {
  const out: Opportunity[] = [];
  const connected = (l: ChannelListing, k: OtaChannel) =>
    l.connections.filter((c) => channelKey(c.channel) === k);
  const monthly = (l: ChannelListing, k: OtaChannel) =>
    Math.floor(
      l.revenue.reduce((sum, r) => (channelKey(r.channel) === k ? sum + r.minor : sum), 0) /
        Math.max(months, 1),
    );
  for (const channel of OTA_CHANNELS)
    for (const l of listings) {
      if (connected(l, channel).length > 0) continue;
      const others = listings.filter((o) => o !== l && o.currency === l.currency);
      const each = others
        .filter((o) => connected(o, channel).some((c) => c.works))
        .flatMap((o) => monthly(o, channel) || []);
      // two listings or more earn there, and at least half of the others do
      if (each.length < 2 || each.length * 2 < others.length) continue;
      out.push({
        kind: "channel_missing",
        key: `channel_missing:${l.propertyId}:${channel}`,
        propertyId: l.propertyId,
        roomTypeId: null,
        currency: l.currency,
        nights: [],
        amountMinor: Math.floor(median(each)!),
        chancePct: null,
        facts: { kind: "channel_missing", channel, earners: each.length },
        changes: [],
      });
    }
  return out;
}
