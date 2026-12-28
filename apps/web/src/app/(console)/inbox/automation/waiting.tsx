"use client";

import { useLocale, useTranslations } from "next-intl";
import { fillHref, lackWords } from "@/components/automatic/words";
import Link from "@/components/link";
import { Alert } from "@/components/ui";
import { listed } from "@/lib/format";
import type { AutomaticPage } from "@/server/automatic";

type Waits = AutomaticPage["waiting"][number];
const SHOWN = 5;

/** Messages that guests should have by now, and what keeps them: one line for each gap to fill. */
export function Waiting({ waiting }: { waiting: readonly Waits[] }) {
  const t = useTranslations("automatic");
  const locale = useLocale();
  const gaps = new Map<string, { fields: readonly string[]; at: Waits; guests: Set<string> }>();
  for (const w of waiting) {
    const fields = w.reason?.why === "missing" ? w.reason.fields : [];
    const key = `${fields.join()}|${w.propertyId}`;
    const gap = gaps.get(key) ?? { fields, at: w, guests: new Set<string>() };
    if (w.guestName) gap.guests.add(w.guestName);
    gaps.set(key, gap);
  }
  const lines = [...gaps.values()];
  return (
    <Alert
      tone="warning"
      live={false}
      title={t("waiting.title", { n: waiting.length })}
      data-testid="messages-waiting"
    >
      <ul className="mt-1 flex flex-col gap-1">
        {lines.slice(0, SHOWN).map(({ fields, at, guests }) => {
          const href = fields.map((f) => fillHref(f, at)).find((h) => h !== null);
          return (
            <li key={`${fields.join()}|${at.propertyId}`}>
              {fields.length > 0
                ? t("waiting.line", {
                    fields: lackWords(t, fields, locale),
                    place: at.propertyTitle,
                    guests: listed([...guests], locale),
                    n: guests.size,
                  })
                : t("waiting.error", { place: at.propertyTitle, name: at.name })}{" "}
              {href ? (
                <Link href={href} className="font-semibold underline">
                  {t("fill")}
                </Link>
              ) : null}
            </li>
          );
        })}
        {lines.length > SHOWN ? <li>{t("waiting.more", { n: lines.length - SHOWN })}</li> : null}
      </ul>
    </Alert>
  );
}
