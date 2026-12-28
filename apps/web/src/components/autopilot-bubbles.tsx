import type { ReactNode } from "react";
import { cn } from "./ui/cn";

/** What a guest wrote, as the inbox shows it. */
export function GuestBubble({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p
      // a guest's language is not the console's
      dir="auto"
      className={cn(
        "max-w-[85%] self-start rounded-2xl rounded-bl-sm bg-background px-3.5 py-2.5 text-sm leading-normal whitespace-pre-wrap",
        className,
      )}
    >
      {children}
    </p>
  );
}

/** An answer nobody has received: the same bubble as ours, drawn as an outline. */
export function DraftBubble({
  children,
  className,
  testId,
}: {
  children: ReactNode;
  className?: string;
  testId?: string;
}) {
  return (
    <p
      dir="auto"
      className={cn(
        "max-w-[85%] self-end rounded-2xl rounded-br-sm border border-dashed border-accent/60 bg-accent-soft/40 px-3.5 py-2.5 text-sm leading-normal whitespace-pre-wrap",
        className,
      )}
      data-testid={testId}
    >
      {children}
    </p>
  );
}

const PATHS = {
  /** a person: "left to you" */
  person: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4.5 20a7.5 7.5 0 0 1 15 0",
  /** a page with a pen: "writes drafts" */
  draft:
    "M13 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7M9 15l1-3.5L18.5 3l2.5 2.5L12.5 14 9 15Z",
  /** a paper plane: "answers on its own" */
  send: "M21 3 10 14M21 3l-7 18-4-7-7-4 18-7Z",
  /** a tick */
  done: "m5 12.5 4.5 4.5L19 7.5",
  /** a clock */
  wait: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7v5l3 2",
} as const;

export function AutopilotIcon({
  name,
  size = 18,
  className,
}: {
  name: keyof typeof PATHS;
  size?: number;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={cn("shrink-0", className)}
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
