"use client";

import { useLocale, useTranslations } from "next-intl";
import type { Why } from "@pms/core";
import { whyWords } from "@/lib/auto-answers";

/** Why people answered, each reason with how often it was the heaviest one. */
export function ReasonCounts({ why }: { why: ReadonlyArray<{ why: Why; n: number }> }) {
  const t = useTranslations("replies");
  const locale = useLocale();
  return (
    <ul className="flex flex-col gap-1.5 text-sm" data-testid="reason-counts">
      {why.map((r) => (
        <li key={r.why} className="flex justify-between gap-4" data-why={r.why}>
          <span>{whyWords(t, { why: r.why }, locale)}</span>
          <span className="text-muted tabular-nums">{r.n}</span>
        </li>
      ))}
    </ul>
  );
}
