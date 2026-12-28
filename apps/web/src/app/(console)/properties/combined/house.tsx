import type { ReactNode } from "react";
import { cn } from "@/components/ui";

/**
 * A house drawn as what it is sold as: the whole across the top, its parts next to each other
 * below, as wide as the whole.
 */
export function House({
  whole,
  parts,
  className,
  ...rest
}: {
  whole: ReactNode;
  parts: ReactNode[];
  className?: string;
  "aria-hidden"?: "true";
}) {
  return (
    <div className={cn("flex flex-col gap-1.5", className)} {...rest}>
      <div className="rounded-t-2xl rounded-b-md bg-accent-soft px-4 py-3">{whole}</div>
      <div className="grid gap-1.5 sm:grid-cols-[repeat(auto-fit,minmax(11rem,1fr))]">
        {parts.map((part, i) => (
          <div
            key={i}
            className={cn(
              "rounded-md border border-border px-4 py-3",
              i === parts.length - 1 && "rounded-b-2xl",
              "sm:rounded-md",
              i === 0 && "sm:rounded-es-2xl",
              i === parts.length - 1 && "sm:rounded-ee-2xl",
            )}
          >
            {part}
          </div>
        ))}
      </div>
    </div>
  );
}
