"use client";

import { useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import { cn } from "@/components/ui";
import { clock, dateThere, dayMonth } from "@/lib/format";
import type { WaitingReply } from "@/server/replies";
import { waitingReplyAction } from "./inbox.actions";

/**
 * Replies already written that have not left, where they will stand in the conversation: when
 * they go, or that they were kept back because the guest wrote first (spec 09 §9.3).
 */
export function WaitingReplies({
  waiting,
  threadId,
  propertyId,
  guestFirstName,
  timeZone,
  onBack,
  onGone,
}: {
  waiting: readonly WaitingReply[];
  threadId: string;
  propertyId: string;
  guestFirstName: string;
  timeZone: string;
  /** The words come back to the reply box. */
  onBack: (body: string) => void;
  /** It left, or a colleague took it back first. */
  onGone: () => void;
}) {
  const t = useTranslations("replies");
  const locale = useLocale();
  const [busy, start] = useTransition();
  const act = (messageId: string, what: "now" | "back") =>
    start(async () => {
      const r = await waitingReplyAction({ threadId, propertyId, messageId, what }).catch(
        () => null,
      );
      if (r === null) onGone();
      else if (what === "back") onBack(r.body);
    });
  const button =
    "rounded-full border border-border-control bg-surface px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-default disabled:opacity-60 pointer-coarse:min-h-11";
  return waiting.map((w) => (
    <div
      key={w.id}
      className={cn(
        "max-w-[78%] self-end rounded-2xl rounded-br-sm border border-dashed px-3.5 py-2.5 text-sm",
        w.state === "held"
          ? "border-warning bg-warning-soft text-warning-soft-foreground"
          : "border-accent bg-surface",
      )}
      data-testid="waiting-reply"
      data-state={w.state}
    >
      <p dir="auto" className="whitespace-pre-wrap wrap-anywhere">
        {w.body}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <span className="me-auto text-xs font-semibold">
          {w.state === "held"
            ? t("later.held", { name: guestFirstName })
            : t("later.goes", {
                when: `${dayMonth(dateThere(w.at, timeZone), locale)}, ${clock(w.at, timeZone, locale)}`,
              })}
        </span>
        <button
          type="button"
          disabled={busy}
          onClick={() => act(w.id, "back")}
          className={button}
          data-testid="waiting-back"
        >
          {t("later.edit")}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => act(w.id, "now")}
          className={button}
          data-testid="waiting-now"
        >
          {t(w.state === "held" ? "later.sendAnyway" : "later.sendNow")}
        </button>
      </div>
    </div>
  ));
}
