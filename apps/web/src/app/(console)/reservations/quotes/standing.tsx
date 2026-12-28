import { Chip } from "@/components/ui";
import type { QuoteLine } from "@/server/quotes";

type Say = (key: string, values?: Record<string, string | number>) => string;

const COLOUR = {
  unsent: "warning",
  open: "accent",
  opened: "success",
  accepted: "success",
  ended: "default",
  gone: "warning",
  withdrawn: "default",
} as const;

/** Where a quote stands, in a word. That it was opened says more than that it is waiting. */
export function StandingChip({
  q,
  t,
}: {
  q: Pick<QuoteLine, "standing" | "sentAt" | "seenAt">;
  t: Say;
}) {
  const at =
    q.standing !== "open" ? q.standing : q.seenAt ? "opened" : q.sentAt ? "open" : "unsent";
  return (
    <Chip color={COLOUR[at]} data-testid="quote-standing" data-standing={at}>
      {t(`standing.${at}`)}
    </Chip>
  );
}
