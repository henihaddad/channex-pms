import { channelKey } from "../pricing/defaults.js";
import type { ChannelCapabilities } from "./types.js";

/**
 * What each channel's messaging API supports (spec 09 §9.2 "capability awareness").
 * The UI shows attachment upload, thread closing and Booking.com's "no reply needed"
 * only where the provider supports them; `direct` threads go out over our own mail.
 */
const CAPS: Record<string, ChannelCapabilities> = {
  booking_com: { attachments: true, closeThread: true, noReplyNeeded: true, messaging: true },
  airbnb: { attachments: true, closeThread: false, noReplyNeeded: false, messaging: true },
  expedia: { attachments: false, closeThread: true, noReplyNeeded: false, messaging: true },
  vrbo: { attachments: false, closeThread: true, noReplyNeeded: false, messaging: true },
  direct: { attachments: true, closeThread: true, noReplyNeeded: false, messaging: true },
};
/** The channels guests can be written to through. */
export const WRITABLE_CHANNELS: readonly string[] = Object.keys(CAPS);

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
