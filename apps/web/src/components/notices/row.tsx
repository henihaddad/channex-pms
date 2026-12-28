import type { ReactNode } from "react";
import { cn } from "@/components/ui";
import type { NoticeItem } from "@/server/notices";
import { TOPIC_ICONS } from "./topic-icon";

/** One notification as it reads everywhere: what it is about, its line, and what came with it. */
export function NoticeLine({
  n,
  aside,
  lines = 2,
}: {
  n: NoticeItem;
  /** At the end of the first line: how long ago. */
  aside?: ReactNode;
  lines?: 1 | 2;
}) {
  return (
    <>
      <span
        aria-hidden="true"
        className={cn(
          "grid size-9 shrink-0 place-items-center rounded-full",
          n.done
            ? "bg-default text-muted"
            : n.urgent
              ? "bg-warning-soft text-warning-soft-foreground"
              : "bg-accent-soft text-accent-soft-foreground",
        )}
      >
        {TOPIC_ICONS[n.topic]}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span
            className={cn(
              "min-w-0 flex-1 wrap-anywhere",
              n.read || n.done ? "font-medium" : "font-bold",
              n.done && "text-muted",
            )}
          >
            {n.title}
          </span>
          {aside}
        </span>
        {n.body ? (
          <span
            className={cn(
              "text-[13px] text-muted wrap-anywhere",
              lines === 1 ? "line-clamp-1" : "line-clamp-2",
            )}
          >
            {/* a guest writes in their own language */}
            {n.topic === "messages" ? <bdi>{n.body}</bdi> : n.body}
          </span>
        ) : null}
      </span>
    </>
  );
}
