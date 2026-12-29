import { siteChannel, type CalendarSite } from "@pms/core";
import { Chip } from "@/components/ui";
import { channelColour } from "@/lib/channels";
import type { CalendarLinkView, LinkStanding } from "@/server/calendar-links";

/** "● Vrbo": in the colour the channel has everywhere else. */
export function SiteName({ site, name }: { site: CalendarSite; name: string }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <span
        aria-hidden="true"
        className="h-2 w-2 shrink-0 rounded-full"
        style={{ background: channelColour(siteChannel(site) ?? "other") }}
      />
      <bdi className="truncate">{name}</bdi>
    </span>
  );
}

const TONE = { fine: "success", paused: "default", failing: "danger", empty: "warning" } as const;

export function StandingChip({ standing, label }: { standing: LinkStanding; label: string }) {
  return (
    <Chip size="sm" color={TONE[standing]} data-testid="link-standing" data-standing={standing}>
      {label}
    </Chip>
  );
}

/** Which link a form is about. */
export const LinkIds = ({ link }: { link: Pick<CalendarLinkView, "id" | "propertyId"> }) => (
  <>
    <input type="hidden" name="linkId" value={link.id} />
    <input type="hidden" name="propertyId" value={link.propertyId} />
  </>
);
