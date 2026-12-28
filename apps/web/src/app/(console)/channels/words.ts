import { day } from "@/lib/format";
import { channelOf } from "./channel-meta";

/** The part of a translator these sentences need: `channels`. */
type Say = ((key: string, values?: Record<string, string | number>) => string) & {
  has: (key: string) => boolean;
};

/** What a stored reason is about, whoever gave it: the matching page, the health poll or Channex. */
const REASONS: ReadonlyArray<[RegExp, string]> = [
  [/^(no_rooms|.*\bMapping: required)$/i, "issueNoRooms"],
  [/^(unmapped_rate_plan|unmapped_room_type|channel_room_unmapped)$/, "issueUnmatched"],
  [/^(duplicate_target|occupancy_gap)$/, "issueMatched"],
  [/^(switched_off|channel deactivated on the provider)$/, "issueOff"],
  [/^refused$/, "issuePermanent"],
  [/^not_answering$/, "issueTemporary"],
];

/**
 * Why a connection is not ready, in the reader's language. A reason nobody has written words for is
 * shown as the channel gave it.
 */
export function issueTexts(issues: readonly string[], t: Say): string {
  const said = issues.map((issue) => {
    const key = REASONS.find(([is]) => is.test(issue))?.[1];
    return key ? t(`detail.${key}`) : issue;
  });
  return [...new Set(said)].join(" ");
}

export interface ChannelEventWords {
  type: string;
  message: string | null;
  propertyTitle: string;
  adapterCode: string | null;
  payload: Record<string, unknown>;
}

/**
 * What happened on a channel, what it means and what to do, in the reader's language, with the
 * channel's own words beside it when it gave any.
 */
export function eventText(
  e: ChannelEventWords,
  t: Say,
  locale: string,
): { text: string; said: string | null } {
  const date = e.payload["removalDate"];
  const said = e.payload["errorType"];
  // a removal without a date, and a type nobody has written words for, keep the stored sentence
  const known = t.has(`event.${e.type}`) && (!e.type.endsWith("removal_warning") || date);
  return {
    text: known
      ? t(`event.${e.type}`, {
          property: e.propertyTitle,
          channel: e.adapterCode ? channelOf(e.adapterCode).name : "Channex",
          date: typeof date === "string" ? day(date, locale) : "",
        })
      : (e.message ?? ""),
    said: known && typeof said === "string" && said !== "" ? said.replaceAll("_", " ") : null,
  };
}
