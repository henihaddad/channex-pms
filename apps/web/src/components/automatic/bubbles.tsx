"use client";

import { useTranslations } from "next-intl";

/** What a guest wrote, as it stands in a conversation. */
export function GuestSaid({ text }: { text: string }) {
  return (
    <p
      dir="auto"
      className="max-w-[88%] self-start rounded-2xl rounded-ss-sm bg-background px-3.5 py-2.5 text-sm leading-normal wrap-anywhere whitespace-pre-wrap"
      data-testid="guest-said"
    >
      {text}
    </p>
  );
}

/** What they read, and under it the same in the language of whoever looks, where that is another. */
export function GuestReads({ text, meaning = null }: { text: string; meaning?: string | null }) {
  const t = useTranslations("answersPage");
  return (
    <div className="flex max-w-[92%] flex-col gap-1.5 self-end" data-testid="guest-reads">
      <p
        dir="auto"
        className="rounded-2xl rounded-ee-sm bg-accent-soft px-3.5 py-2.5 text-sm leading-normal wrap-anywhere whitespace-pre-wrap text-accent-soft-foreground"
      >
        {text}
      </p>
      {meaning ? (
        <details className="text-xs text-muted">
          <summary className="cursor-pointer font-semibold pointer-coarse:py-3">
            {t("meaning")}
          </summary>
          <p dir="auto" className="mt-1 whitespace-pre-wrap">
            {meaning}
          </p>
        </details>
      ) : null}
    </div>
  );
}
