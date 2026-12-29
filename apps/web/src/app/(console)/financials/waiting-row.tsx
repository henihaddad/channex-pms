import type { ReactNode } from "react";
import Link from "@/components/link";
import { cn } from "@/components/ui";

/**
 * One line of a list of what money needs from somebody: who, what it is about, what happens next and
 * how much. The line leads to the page that clears it; what can be done right here stands below it.
 */
export function WaitingRow({
  who,
  what,
  next,
  amount,
  to,
  children,
}: {
  who: string;
  what: string;
  /** `turn`: nothing happens by itself any more, somebody here has to do something. */
  next?: { text: string; turn: boolean } | undefined;
  amount: string;
  to: string | null;
  children?: ReactNode;
}) {
  const line = (
    <>
      <span className="min-w-0">
        <span className="block truncate text-sm font-semibold text-foreground">
          <bdi>{who}</bdi>
        </span>
        <span className="block text-xs text-muted">{what}</span>
        {next ? (
          <span
            className={cn("block text-xs", next.turn ? "font-semibold text-warning" : "text-muted")}
          >
            {next.text}
          </span>
        ) : null}
      </span>
      <bdi dir="ltr" className="shrink-0 text-sm font-semibold tabular-nums">
        {amount}
      </bdi>
    </>
  );
  const shape = "-mx-2 flex items-start justify-between gap-4 rounded-control px-2 py-2.5";
  return (
    <li className={cn("border-b border-border last:border-b-0", children && "pb-3")}>
      {to ? (
        <Link href={to} className={cn(shape, "hover:bg-surface-secondary")}>
          {line}
        </Link>
      ) : (
        <div className={shape}>{line}</div>
      )}
      {children}
    </li>
  );
}
