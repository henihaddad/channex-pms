import { useTranslations } from "next-intl";
import { Chip } from "@/components/ui";
import { channelNameOf } from "@/lib/channels";
import { share, signed } from "@/lib/format";
import type { ChannelAdds } from "./types";

/** How a place's channel markups read in a line or a chip, for server and client pages alike. */

/** A figure the channel does not go by: guests there pay something else than the calendar says. */
export const unsent = (a: ChannelAdds): boolean =>
  a.state === "own" && (a.markupBps > 0 || (a.nowBps ?? 0) > 0);

export const MARKUP_COLOUR = {
  same: "success",
  sending: "info",
  refused: "danger",
  own: "warning",
  later: "default",
  off: "default",
} as const;

/** "Airbnb +3.1%". */
export const markupOf = (a: ChannelAdds, locale: string): string =>
  `${channelNameOf(a.channel)} ${signed(a.markupBps, share(a.markupBps, locale), locale)}`;

/** The same for each channel the place is on. */
export const markupList = (adds: readonly ChannelAdds[], locale: string): string[] =>
  adds.filter((a) => a.state !== "off" && a.markupBps > 0).map((a) => markupOf(a, locale));

/** In a list only what is not settled gets a chip: the rest reads as it is. */
export function MarkupChip({ adds }: { adds: readonly ChannelAdds[] }) {
  const t = useTranslations("feesPage");
  const state = adds.some((a) => a.state === "refused")
    ? "refused"
    : adds.some(unsent)
      ? "own"
      : adds.some((a) => a.state === "sending")
        ? "sending"
        : null;
  return state ? (
    <Chip size="sm" color={MARKUP_COLOUR[state]} data-testid="markup-state" data-state={state}>
      {t(`adds.list.${state}`)}
    </Chip>
  ) : null;
}
