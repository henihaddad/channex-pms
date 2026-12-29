import { channelKey } from "../pricing/defaults.js";
import type { ChannelCapabilities } from "./types.js";

/**
 * What each channel's messaging API supports (spec 09 §9.2 "capability awareness").
 * The UI shows attachment upload, thread closing and Booking.com's "no reply needed"
 * only where the provider supports them; `direct` threads go out over our own mail.
 * docs: api-v.1-documentation/messages-collection ("only these 3 channels are supported currently")
 */
const CAPS: Record<string, ChannelCapabilities> = {
  booking_com: { attachments: true, closeThread: true, noReplyNeeded: true, messaging: true },
  airbnb: { attachments: true, closeThread: false, noReplyNeeded: false, messaging: true },
  expedia: { attachments: false, closeThread: true, noReplyNeeded: false, messaging: true },
  direct: { attachments: true, closeThread: true, noReplyNeeded: false, messaging: true },
};
const NONE: ChannelCapabilities = {
  attachments: false,
  closeThread: false,
  noReplyNeeded: false,
  messaging: false,
};

/**
 * Channex OTA names ("Booking.com", "AirBNB") and our own codes normalise to one provider code: one
 * of ours, or the channel's own name as a code ("agoda", "hopper_homes"), so that a small channel is
 * not lost among "other". `providerCodeSql` in @pms/db says the same to the database.
 */
export function providerCode(name: string | null | undefined): string {
  const key = channelKey(name);
  if (key !== "other" || !name) return key;
  const words = name.toLowerCase().match(/[a-z0-9]+/g);
  return words ? words.join("_") : name.trim();
}

export function channelCapabilities(provider: string): ChannelCapabilities {
  return CAPS[providerCode(provider)] ?? NONE;
}

/**
 * Whether this guest is written to by mail (spec 09 §9.2): whoever booked here, and the guest of a
 * channel that hands us its bookings but no conversations. Everybody else in the channel's own.
 */
export const writtenByMail = (provider: string): boolean =>
  providerCode(provider) === "direct" || !channelCapabilities(provider).messaging;

/**
 * Where a guest is written to about money they pay the host (spec 10 §10.4d): where they are written
 * to about everything else, as the channel's guest looks for news of their booking there and the
 * channel sees what was said. Null for Airbnb, which lets no host ask for money anywhere but there.
 */
export type MoneyTalk = "mail" | "conversation";
export function moneyTalk(otaName: string | null): MoneyTalk | null {
  if (channelKey(otaName) === "airbnb") return null;
  return writtenByMail(providerCode(otaName)) ? "mail" : "conversation";
}
