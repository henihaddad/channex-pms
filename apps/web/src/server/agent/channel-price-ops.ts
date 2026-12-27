import { z } from "zod";
import {
  channelSplit,
  channelTitle,
  markupToKeep,
  Money,
  OTA_CHANNELS,
  type OtaChannel,
} from "@pms/core";
import { HttpProblem } from "../errors";
import {
  channelPricesView,
  saveChannelPrices,
  type ChannelFeeRow,
  type ChannelPriceCell,
  type ChannelPriceRow,
} from "../channel-prices";
import { op } from "./op";

/**
 * Prices on each channel for the host's assistant (spec 06 §6.6a, spec 04 §4.7a): what a
 * channel keeps, what is added there, and what is left of a typical night. The sums are the
 * console page's own, so the assistant never works out a percentage by itself.
 */

const byProperty = (i: { propertyId: string }) => ({ kind: "property" as const, id: i.propertyId });
const percent = (bps: number) => bps / 100;

const channelRow = (c: ChannelFeeRow) => ({
  channel: c.channel,
  name: channelTitle(c.channel),
  listings: c.listings,
  keepsPercent: c.feeBps === null ? null : percent(c.feeBps),
  source:
    c.typedBps !== null
      ? "typed by the host"
      : c.measured
        ? `measured on ${String(c.measured.bookings)} of the host's own bookings`
        : "not known yet",
  markupThatCoversIt: c.feeBps === null ? null : percent(markupToKeep(c.feeBps)),
});

/** One listing on one channel, in the numbers a host asks for. */
function onChannel(
  row: ChannelPriceRow,
  channel: OtaChannel,
  cell: ChannelPriceCell,
  feeBps: number | null,
) {
  const night =
    row.priceMinor === null || feeBps === null
      ? null
      : channelSplit(Money.of(row.priceMinor, row.currency), cell.wantedBps, feeBps);
  return {
    channel,
    markupPercent: percent(cell.wantedBps),
    ...(night
      ? {
          guestPaysMinor: night.guestPays.minor,
          channelKeepsMinor: night.channelKeeps.minor,
          hostKeepsMinor: night.hostKeeps.minor,
        }
      : {}),
    status: cell.standing,
    ...(cell.standing === "on" && cell.sentAt ? { since: cell.sentAt } : {}),
    ...(cell.problem ? { problem: cell.problem.message } : {}),
  };
}

export const getChannelPrices = op({
  name: "get_channel_prices",
  title: "Get prices on each channel",
  description:
    "What each booking channel keeps of a price, what the host adds there to cover it, and what a guest pays and the host keeps for a typical night, per listing. The fee is taken from the raised price, so covering 15.5% takes 18.35%: use markupThatCoversIt instead of the fee itself. status says how it stands on the channel: on (the channel has it), sending (saved here, not confirmed yet), refused (problem says why), waits (sent once the listing sells there), unconfirmed (typed before prices could be sent: never sent until the host saves it again), none (nothing added).",
  permission: "yield_rule:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({
    propertyId: z.string().min(1).max(64).optional().describe("Only this property"),
  }),
  rest: { method: "GET", path: "/api/v1/pricing/channels" },
  run: async (ctx, i) => {
    const view = await channelPricesView(ctx, i.propertyId ? { propertyId: i.propertyId } : {});
    const fees = new Map(view.channels.map((c) => [c.channel, c.feeBps]));
    return {
      channels: view.channels.map(channelRow),
      listings: view.listings
        .filter((l) => Object.keys(l.on).length > 0)
        .map((l) => ({
          propertyId: l.id,
          listing: l.title,
          currency: l.currency,
          typicalNightMinor: l.priceMinor,
          channels: OTA_CHANNELS.flatMap((channel) => {
            const cell = l.on[channel];
            return cell ? [onChannel(l, channel, cell, fees.get(channel) ?? null)] : [];
          }),
        })),
    };
  },
});

export const setChannelMarkup = op({
  name: "set_channel_markup",
  title: "Set a channel's markup",
  description:
    "Set what is added to a listing's prices on one booking channel, in percent (0 adds nothing), and send it there. Every future night on that channel changes; prices in the calendar and on the host's own booking site stay as they are, and bookings already made keep their price. To cover the channel's fee exactly, pass markupThatCoversIt from get_channel_prices. Only change it when the host asked for it.",
  permission: "yield_rule:update",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: byProperty,
  schema: z.object({
    propertyId: z.string().min(1).max(64).describe("Property id from get_channel_prices"),
    channel: z.enum(OTA_CHANNELS).describe("The booking channel"),
    markupPercent: z
      .number()
      .min(0)
      .max(100)
      .describe("Percent added to every price there, two decimals at most, such as 18.35"),
  }),
  rest: { method: "PUT", path: "/api/v1/pricing/channels" },
  run: async (ctx, i) => {
    await saveChannelPrices(ctx, {
      fees: [],
      markups: [
        { propertyId: i.propertyId, channel: i.channel, bps: Math.round(i.markupPercent * 100) },
      ],
    });
    const view = await channelPricesView(ctx, { propertyId: i.propertyId });
    const row = view.listings[0];
    const cell = row?.on[i.channel];
    if (!row || !cell)
      throw new HttpProblem(404, "not_connected", "This listing is not connected to that channel");
    const fee = view.channels.find((c) => c.channel === i.channel)?.feeBps ?? null;
    return {
      propertyId: row.id,
      listing: row.title,
      currency: row.currency,
      typicalNightMinor: row.priceMinor,
      ...onChannel(row, i.channel, cell, fee),
      note: "Saved and queued for the channel; get_channel_prices shows when the channel has it.",
    };
  },
});
