"use client";

import { useRouter } from "next/navigation";
import { useOptimistic, useTransition } from "react";
import { useTranslations } from "next-intl";
import { Select } from "@/components/ui";

/** Whose guest the messages are shown to, and what that guest reads. */
export function Whose({
  listings,
  listing,
  language,
  languages,
}: {
  listings: Array<{ id: string; title: string }>;
  listing: string | null;
  language: string;
  languages: Array<{ code: string; name: string }>;
}) {
  const t = useTranslations("readyMessages");
  const router = useRouter();
  const [busy, start] = useTransition();
  // what was picked counts at once: a second choice must not undo the first while the page loads
  const [picked, pick] = useOptimistic({ listing: listing ?? "", language });
  const show = (choice: { listing?: string; language?: string }) =>
    start(() => {
      const next = { ...picked, ...choice };
      pick(next);
      const q = new URLSearchParams(Object.entries(next).filter(([, v]) => v !== ""));
      router.replace(`/inbox/automation/ready?${q.toString()}`, { scroll: false });
    });
  return (
    <div
      className="grid w-full grid-cols-[minmax(0,1fr)] gap-3 sm:w-auto sm:grid-cols-[repeat(2,minmax(11rem,1fr))]"
      aria-busy={busy || undefined}
    >
      {listings.length > 1 ? (
        <Select
          label={t("listing")}
          size="sm"
          value={picked.listing}
          onChange={(v) => show({ listing: v })}
          options={listings.map((l) => ({ value: l.id, label: l.title }))}
          testId="ready-listing"
        />
      ) : null}
      <Select
        label={t("language")}
        size="sm"
        value={picked.language}
        onChange={(v) => show({ language: v })}
        options={languages.map((l) => ({ value: l.code, label: l.name }))}
        testId="ready-language"
      />
    </div>
  );
}
