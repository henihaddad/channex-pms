"use client";

import { useEffect, useId, useRef } from "react";
import { useTranslations } from "next-intl";
import type { AssistantFeature, Rewrite } from "@pms/core";
import Link from "@/components/link";
import { cn } from "@/components/ui";
import { bringIntoSight } from "@/lib/in-sight";

/** The organization's model as the reply box needs it: no key, no address (spec 09 §9.3a). */
export interface DeskAssistant {
  /** Null until somebody connects one. */
  name: string | null;
  features: readonly AssistantFeature[];
  /** The person here could connect one. */
  mayConnect: boolean;
}

export type Helping = "draft" | "translate" | Rewrite;

const REWRITES = ["friendlier", "shorter", "formal", "correct"] as const;

/**
 * Help with the words, one button away and never in the way: write the reply, change its tone, put
 * it into the guest's language. Whatever comes back lands in the box to be read; it sends nothing.
 */
export function AssistantMenu({
  assistant,
  hasText,
  ownWords,
  translateTo,
  busy,
  open,
  onOpen,
  onClose,
  onHelp,
}: {
  assistant: DeskAssistant;
  hasText: boolean;
  /** What stands in the box was typed by a person: "write a reply" becomes "write it out". */
  ownWords: boolean;
  /** The guest's language in words, when the text is in another one and something can translate it. */
  translateTo: string | null;
  busy: Helping | null;
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  onHelp: (how: Helping) => void;
}) {
  const t = useTranslations("replies.ai");
  const panel = useId();
  const box = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    first.current?.querySelector<HTMLElement>("button:not(:disabled), a")?.focus({
      preventScroll: true,
    });
    bringIntoSight(first.current?.parentElement ?? null);
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", key);
    };
  }, [open, onClose]);
  const can = (f: AssistantFeature) => assistant.name !== null && assistant.features.includes(f);
  // nothing it could do and nobody who could change that: no button
  if (assistant.name === null && !assistant.mayConnect && translateTo === null) return null;
  const item = (how: Helping, title: string, hint: string | null, off = false) => (
    <button
      key={how}
      type="button"
      disabled={off || busy !== null}
      onClick={() => onHelp(how)}
      data-testid={`ai-${how}`}
      className="rounded-xl px-3 py-2 text-start text-sm hover:bg-selected focus-visible:bg-selected disabled:opacity-45 pointer-coarse:min-h-11"
    >
      <span className="block font-semibold">{title}</span>
      {hint ? <span className="block text-xs text-muted">{hint}</span> : null}
    </button>
  );
  return (
    <div ref={box}>
      <button
        type="button"
        onClick={open ? onClose : onOpen}
        aria-expanded={open}
        aria-controls={open ? panel : undefined}
        data-testid="ai-open"
        className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border-control px-2.5 text-xs font-semibold text-muted hover:text-foreground pointer-coarse:min-h-11"
      >
        <Spark className={cn("size-3.5", busy && "animate-pulse text-accent")} />
        {t("open")}
      </button>
      {open ? (
        <div
          id={panel}
          role="group"
          aria-label={t("title")}
          className="absolute end-0 bottom-full z-30 mb-1.5 flex w-[min(20rem,100%)] flex-col rounded-2xl border border-border bg-surface p-1.5 shadow-float"
          data-testid="ai-menu"
        >
          <div ref={first} className="flex flex-col">
            {can("draft")
              ? item(
                  "draft",
                  ownWords ? t("writeOut") : t("write"),
                  ownWords ? t("writeOutHint") : t("writeHint"),
                )
              : null}
            {translateTo !== null
              ? item("translate", t("translateTo", { language: translateTo }), null, !hasText)
              : null}
            {can("rewrite") ? (
              <div className="grid grid-cols-2">
                {REWRITES.map((how) => item(how, t(how), null, !hasText))}
              </div>
            ) : null}
            {assistant.name === null && assistant.mayConnect ? (
              <div className="flex flex-col gap-2 px-3 py-2 text-sm">
                <p className="font-semibold">{t("offTitle")}</p>
                <p className="text-xs text-muted">{t("offText")}</p>
                <Link
                  href="/settings/assistant"
                  className="self-start text-xs font-semibold text-accent underline"
                  data-testid="ai-connect"
                >
                  {t("connect")}
                </Link>
              </div>
            ) : null}
          </div>
          {assistant.name !== null ? (
            <p className="mt-1 border-t border-default px-3 pt-2 pb-1 text-[11px] leading-snug text-muted">
              {t("private", { model: assistant.name })}{" "}
              {assistant.mayConnect ? (
                <Link href="/settings/assistant" className="underline">
                  {t("settings")}
                </Link>
              ) : null}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function Spark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className={cn("shrink-0 fill-current", className)}>
      <path d="M7 1.5c.5 3.6 1.9 5 5.5 5.5-3.6.5-5 1.9-5.5 5.5C6.5 8.9 5.1 7.5 1.5 7 5.1 6.5 6.5 5.1 7 1.5Z" />
      <path d="M12.5 10c.2 1.7.8 2.3 2.5 2.5-1.7.2-2.3.8-2.5 2.5-.2-1.7-.8-2.3-2.5-2.5 1.7-.2 2.3-.8 2.5-2.5Z" />
    </svg>
  );
}
