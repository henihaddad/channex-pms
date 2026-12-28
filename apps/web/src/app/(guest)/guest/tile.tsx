import type React from "react";
import { cn } from "@/components/ui";

/** A white card of the guest's page. */
export function Tile({
  title,
  children,
  className,
  ...rest
}: { title?: React.ReactNode; children: React.ReactNode; className?: string } & Omit<
  React.ComponentProps<"section">,
  "title"
>) {
  return (
    <section
      className={cn(
        "flex flex-col gap-2 rounded-2xl border border-border bg-surface p-[18px]",
        className,
      )}
      {...rest}
    >
      {title ? <h2 className="text-base font-bold text-foreground">{title}</h2> : null}
      {children}
    </section>
  );
}
