import type { Money } from "../shared/money.js";
import {
  MAX_MARKUP_BPS,
  OTA_CHANNELS,
  channelKey,
  guestPrice,
  type OtaChannel,
  type PricingDefaults,
} from "./defaults.js";

/**
 * Prices on each channel (spec 06 §6.6a). A channel keeps a part of what the guest pays;
 * what the host adds there decides who bears it. Nothing here talks to a channel: the
 * connection remembers what was sent, the property says what is wanted, and a job makes
 * the two equal (rule 6: local state is authoritative, the provider is a mirror).
 *
 * Persona: the `revenue_manager` of spec 02 and the owner-operator who prices by hand.
 */

/** A channel that keeps more than half of the price is a typo; +100 % covers exactly half. */
export const MAX_FEE_BPS = 5_000;

/**
 * What to add so that the host keeps the whole price after the channel took its part.
 * The fee is a part of the raised price, so 15.5 % needs 18.35 %, not 15.5 %. Rounded up
 * to the next hundredth of a percent: rounding down would leave the host short.
 */
export function markupToKeep(feeBps: number): number {
  const fee = Math.min(MAX_FEE_BPS, Math.max(0, Math.trunc(feeBps)));
  return Math.min(MAX_MARKUP_BPS, Math.ceil((fee * 10_000) / (10_000 - fee)));
}

/**
 * The host's own price behind a price read off a channel: what is added there taken out
 * again, to the cent. Reading a raised price back as the host's own would add it twice.
 */
export function beforeMarkup(guestPays: Money, markupBps: number): Money {
  return guestPays.multiply(10_000, 10_000 + markupBps, "half-up");
}

export interface ChannelSplit {
  /** What the channel charges for the night. */
  guestPays: Money;
  channelKeeps: Money;
  hostKeeps: Money;
}

/** One night on a channel: the price there and who gets which part of it. */
export function channelSplit(local: Money, markupBps: number, feeBps: number): ChannelSplit {
  const guestPays = guestPrice(local, markupBps);
  const channelKeeps = guestPays.multiply(feeBps, 10_000, "half-up");
  return { guestPays, channelKeeps, hostKeeps: guestPays.subtract(channelKeeps) };
}

/**
 * The part a channel kept, measured on the bookings it reported a commission for. `net`
 * says the totals are what the channel paid out (Airbnb through Channex saves the payout,
 * docs: channel-api-examples/airbnb › booking_amount_settings), so the guest paid the
 * total plus the fee. Null when nothing was reported or the answer makes no sense.
 */
export function measuredFee(t: {
  totalMinor: number;
  commissionMinor: number;
  net: boolean;
}): number | null {
  const paid = t.net ? t.totalMinor + t.commissionMinor : t.totalMinor;
  if (t.commissionMinor <= 0 || paid <= 0) return null;
  const bps = Math.round((t.commissionMinor * 10_000) / paid);
  return bps > 0 && bps <= MAX_FEE_BPS ? bps : null;
}

/** What the provider holds for one connection against what the host asked for. */
export interface MarkupState {
  /** Basis points the property asks for on this channel. */
  wantedBps: number;
  /**
   * Basis points the channel has; null while its price rule was never ours. That is a
   * connection from before markups could be sent, or one that has not started selling.
   */
  sentBps: number | null;
}

/** Whether the channel has something else than what was asked for, as far as we know. */
export const markupWaiting = (s: MarkupState): boolean => s.wantedBps !== (s.sentBps ?? 0);

/**
 * Saved on a connection whose price rule was never ours. The host may have typed the same
 * number into the channel's extranet since, and sent from here on top of it the fee would be
 * added twice, so it waits for the host's word.
 */
export const markupUnconfirmed = (s: MarkupState): boolean => s.sentBps === null && s.wantedBps > 0;

/** Why a markup is not on the channel yet. */
export interface MarkupProblem {
  /**
   * `refused`: the provider said no, and trying the same again changes nothing.
   * `unreachable`: no answer, tried again by itself. `not_mapped`: the channel has not
   * confirmed the listing yet (Airbnb takes a moment), tried again as well.
   */
  kind: "refused" | "unreachable" | "not_mapped";
  message: string;
  /** What was being sent, so another value is tried even after a refusal. */
  wantedBps: number;
  at: string;
}

/**
 * Whether to send now: the price rule is ours to keep, something is waiting, and it is not a
 * value the channel already refused.
 */
export const markupDue = (s: MarkupState, problem: MarkupProblem | null): boolean =>
  s.sentBps !== null &&
  markupWaiting(s) &&
  !(problem?.kind === "refused" && problem.wantedBps === s.wantedBps);

/**
 * Where the markup of one listing on one channel stands, for the host:
 * `none` nothing is added; `on` the channel has it; `sending` on its way, or tried again by
 * itself; `refused` the channel said no to this number; `waits` the connection does not sell
 * yet and gets it when it does; `unconfirmed` saved before prices were sent from here.
 */
export type MarkupStanding = "none" | "on" | "sending" | "refused" | "waits" | "unconfirmed";

export function markupStanding(
  s: MarkupState,
  problem: MarkupProblem | null,
  /** Whether the connection takes prices now. */
  sells: boolean,
): MarkupStanding {
  if (!markupWaiting(s)) return s.wantedBps === 0 ? "none" : "on";
  if (!sells) return "waits";
  if (markupUnconfirmed(s)) return "unconfirmed";
  return markupDue(s, problem) ? "sending" : "refused";
}

/**
 * What each channel adds today, from what was sent to the connections that sell there
 * (`{ AirBNB: 1835 }`). The price a guest sees on a channel follows from this, never from
 * the wish: a markup still waiting or refused is not on the channel.
 */
export function markupsOnChannels(
  sent: Readonly<Record<string, number | null>> | null | undefined,
): PricingDefaults["markupBps"] {
  const out: PricingDefaults["markupBps"] = {};
  for (const [adapter, bps] of Object.entries(sent ?? {})) {
    const channel = channelKey(adapter);
    if (bps === null || !(OTA_CHANNELS as readonly string[]).includes(channel)) continue;
    const ota = channel as OtaChannel;
    out[ota] = Math.max(out[ota] ?? 0, bps);
  }
  return out;
}
