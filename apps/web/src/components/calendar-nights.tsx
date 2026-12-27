import type { ReactNode } from "react";
import type { CalendarNights } from "@/server/calendar-links";
import Link from "@/components/link";
import { Chip, cn } from "@/components/ui";
import { nightsBetween, stay } from "@/lib/format";
import { doesText, type SayLinks } from "./calendar-link-text";

const KIND = { stay: "accent", closed: "default", taken: "info" } as const;

/**
 * What is in another site's calendar, range by range, with what each one does here (spec 06
 * §6.7a): the same rows before the calendar is linked and after.
 */
export function CalendarNightsList({
  nights,
  site,
  say,
  locale,
  takeClosed = true,
}: {
  nights: readonly CalendarNights[];
  site: string;
  say: SayLinks;
  locale: string;
  /** In a preview, the choice as it stands in the form. */
  takeClosed?: boolean;
}) {
  return (
    <div role="table" aria-label={say("nights.title")} className="text-sm">
      <div
        role="row"
        className="hidden gap-4 border-b border-border pb-2 text-xs font-semibold text-muted sm:grid sm:grid-cols-3"
      >
        <span role="columnheader">{say("nights.when")}</span>
        <span role="columnheader">{say("nights.there", { site })}</span>
        <span role="columnheader">{say("nights.here")}</span>
      </div>
      <div role="rowgroup" className="divide-y divide-border">
        {nights.map((n) => (
          <Row
            key={n.id ?? `${n.from}|${n.to}|${n.kind}`}
            n={
              n.kind === "closed" && n.outcome === "adds" && !takeClosed
                ? { ...n, outcome: "left" }
                : n
            }
            say={say}
            locale={locale}
          />
        ))}
      </div>
    </div>
  );
}

function Row({ n, say, locale }: { n: CalendarNights; say: SayLinks; locale: string }) {
  const does = doesText(n, say);
  const text: ReactNode = n.stay ? (
    <Link href={`/reservations/${n.stay.id}`} className="font-semibold hover:underline">
      {does}
    </Link>
  ) : (
    does
  );
  return (
    <div
      role="row"
      className="grid grid-cols-[minmax(0,1fr)] gap-x-4 gap-y-1 py-3 sm:grid-cols-3 sm:items-baseline"
      data-testid="calendar-range"
      data-kind={n.kind}
      data-outcome={n.outcome}
    >
      <span role="cell" className="font-semibold tabular-nums">
        <bdi>{stay(n.from, n.to, locale)}</bdi>{" "}
        <span className="font-normal text-muted">
          {say("nights.count", { n: nightsBetween(n.from, n.to) })}
        </span>
      </span>
      <span role="cell" className="flex min-w-0 items-center gap-2">
        <Chip size="sm" color={KIND[n.kind]}>
          {say(`nights.kind.${n.kind}`)}
        </Chip>
        {/* what the site wrote, which can be a name in any language */}
        <bdi className="min-w-0 truncate text-muted">{n.summary}</bdi>
      </span>
      <span
        role="cell"
        className={cn(
          "min-w-0",
          n.outcome === "clash" ? "font-semibold text-danger" : "text-muted",
        )}
      >
        {text}
      </span>
    </div>
  );
}
