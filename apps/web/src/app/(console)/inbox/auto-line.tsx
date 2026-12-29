"use client";

import { useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import { cn, type ToastMessage } from "@/components/ui";
import { autoLine } from "@/lib/auto-answers";
import type { AutoAnswerHere } from "@/server/auto-answers";
import { autoAnswerHereAction } from "./inbox.actions";

/**
 * Over the reply box: when the answer in it goes out by itself, and one press that holds it back;
 * or what leaves it to a person (spec 09 §9.2b). Sending it at once is the box's own button, and
 * changing it is typing: whoever writes comes before the machine.
 */
export function AutoLine({
  now,
  here,
  writing,
  threadId,
  propertyId,
  show,
}: {
  now: AutoAnswerHere;
  here: boolean;
  writing: boolean;
  threadId: string;
  propertyId: string;
  show: (m: ToastMessage | null) => void;
}) {
  const t = useTranslations("replies");
  const locale = useLocale();
  const [busy, start] = useTransition();
  const line = autoLine(t, now, { here, writing }, locale);
  const press = (what: "stop" | "resume" | "by_itself") =>
    start(async () => {
      const done = await autoAnswerHereAction({ threadId, propertyId, what }).catch(() => null);
      if (!done) return show({ text: t(done === null ? "failed" : "auto.late"), error: true });
      show({
        text: t(`auto.said.${what}`),
        ...(what === "stop" ? { action: { label: t("undo"), run: () => press("resume") } } : {}),
      });
    });
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px]",
        now.state === "goes" && "rounded-xl bg-accent-soft px-3 py-2 text-accent-soft-foreground",
        now.state === "stopped" && "rounded-xl bg-default px-3 py-2",
        now.state === "left" && "text-muted",
      )}
      data-testid="auto-line"
      data-state={now.state}
    >
      <span className="min-w-0 flex-1 basis-56">{line.text}</span>
      {line.press ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => press(line.press!)}
          className="text-xs font-semibold underline disabled:opacity-60 pointer-coarse:min-h-11"
          data-testid={`auto-${line.press}`}
        >
          {t(`auto.press.${line.press}`)}
        </button>
      ) : null}
    </div>
  );
}
