import { channelKey } from "../pricing/defaults.js";
import type { CheckInSettings } from "./settings.js";

/** A stay this long is a monthly one to Airbnb, which may have a contract. */
export const AIRBNB_CONTRACT_NIGHTS = 28;

/** Something the host asks for that is not asked of this guest, because of where they booked. */
export type LeftOut = "names" | "rules" | "hold";

export interface ChannelRules {
  settings: CheckInSettings;
  leftOut: readonly LeftOut[];
  /** Whether the guest may be sent to the form on our own page at all. */
  mayLink: boolean;
  /** Only what the law asks for may keep the door code back, not the hour or a signature. */
  holdForLawOnly: boolean;
}

/**
 * What the channel a guest booked on lets a host ask of them. Airbnb, for stays booked from
 * 20 November 2026 (https://www.airbnb.com/help/article/4169): no personal data and no form on
 * another website, unless the law or the building wants it, and then the listing says what and
 * why; no contract to sign for less than 28 nights, but where the law asks for one. Kept for
 * every Airbnb stay, whenever it was booked: the older rules did not allow a form as the way in
 * either.
 */
export function onChannel(
  settings: CheckInSettings,
  s: {
    channel: string | null;
    nights: number;
    /** The law of the listing's country asks for the guests, and the host wants that done. */
    byLaw: boolean;
  },
): ChannelRules {
  if (s.channel === null || channelKey(s.channel) !== "airbnb")
    return { settings, leftOut: [], mayLink: true, holdForLawOnly: false };
  const leftOut: LeftOut[] = [];
  if (settings.names && !s.byLaw) leftOut.push("names");
  const rules = settings.rules.ask && s.nights >= AIRBNB_CONTRACT_NIGHTS;
  if (settings.rules.ask && !rules) leftOut.push("rules");
  if (settings.holdCode && !s.byLaw) leftOut.push("hold");
  return {
    settings: {
      ...settings,
      names: settings.names && s.byLaw,
      rules: { ...settings.rules, ask: rules },
      holdCode: settings.holdCode && s.byLaw,
    },
    leftOut,
    mayLink: s.byLaw,
    holdForLawOnly: true,
  };
}
