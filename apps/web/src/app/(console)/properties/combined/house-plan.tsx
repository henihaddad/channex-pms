import { cn } from "@/components/ui";

export interface PlanPart {
  id: string;
  title: string;
  /** "Sleeps 4", "2 of 6 rooms". */
  line: string;
  /** How wide it is drawn: the beds it has. */
  weight: number;
}

/**
 * The house as it is sold: the whole place across the top, what it is made of underneath. It
 * says in one look why a stay in one closes the others.
 */
export function HousePlan({
  whole,
  parts,
  empty,
  className,
}: {
  whole: { title: string; line: string } | null;
  parts: readonly PlanPart[];
  /** What is still to be chosen, shown where it will be. */
  empty?: { whole: string; parts: string };
  className?: string;
}) {
  const cell = "flex min-w-0 flex-col rounded-lg px-3 py-2.5";
  return (
    <div
      className={cn("flex flex-col gap-1 rounded-xl border border-border p-1 text-sm", className)}
      data-testid="house-plan"
    >
      <div
        className={cn(
          cell,
          whole ? "bg-selected" : "border border-dashed border-border text-muted",
        )}
      >
        {whole ? (
          <>
            <span className="truncate font-semibold">
              <bdi>{whole.title}</bdi>
            </span>
            <span className="text-xs text-muted">{whole.line}</span>
          </>
        ) : (
          <span className="text-xs">{empty?.whole}</span>
        )}
      </div>
      {parts.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {parts.map((p) => (
            <div
              key={p.id}
              className={cn(cell, "basis-36 bg-default")}
              style={{ flexGrow: Math.max(1, p.weight) }}
            >
              <span className="truncate font-medium">
                <bdi>{p.title}</bdi>
              </span>
              <span className="text-xs text-muted">{p.line}</span>
            </div>
          ))}
        </div>
      ) : empty ? (
        <div className={cn(cell, "border border-dashed border-border text-xs text-muted")}>
          {empty.parts}
        </div>
      ) : null}
    </div>
  );
}
