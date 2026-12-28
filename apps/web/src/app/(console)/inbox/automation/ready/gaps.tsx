import Link from "@/components/link";
import { placeFor, variableWords, type SayWords } from "@/components/message-words";
import type { MessageGap } from "@/server/message-library";

const SHOWN = 3;

/** What to write down so that a message says everything everywhere, with the way to do it. */
export function Gaps({ gaps, t }: { gaps: readonly MessageGap[]; t: SayWords }) {
  if (gaps.length === 0) return null;
  return (
    <ul className="flex flex-col gap-1.5 text-xs leading-relaxed" data-testid="message-gaps">
      {gaps.map((g) => (
        <li
          key={`${g.variable}-${String(g.stops)}`}
          data-stops={g.stops || undefined}
          className={g.stops ? "text-warning-soft-foreground" : "text-muted"}
        >
          <span className="font-semibold first-letter:uppercase">
            {variableWords(g.variable, t)}
          </span>
          {": "}
          {t(g.stops ? "stops" : "leftOut", { n: g.listings.length })}{" "}
          {g.listings.slice(0, SHOWN).map((l, i) => {
            const href = placeFor(g.variable, l.id);
            return (
              <span key={l.id}>
                {i > 0 ? " · " : ""}
                {href ? (
                  <Link href={href} className="font-semibold text-accent hover:underline">
                    <bdi>{l.title}</bdi>
                  </Link>
                ) : (
                  <bdi>{l.title}</bdi>
                )}
              </span>
            );
          })}
          {g.listings.length > SHOWN ? (
            <bdi dir="ltr"> +{String(g.listings.length - SHOWN)}</bdi>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
