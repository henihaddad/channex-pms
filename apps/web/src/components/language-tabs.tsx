"use client";

import { useLocale, useTranslations } from "next-intl";
import { GUEST_LANGUAGES } from "@pms/core";
import { cn, Select } from "@/components/ui";
import { languageName } from "@/lib/format";

/** In the order guests' languages stand in everywhere. */
const place = (l: string): number => (GUEST_LANGUAGES as readonly string[]).indexOf(l);

/** The languages something is written in, its main one first. */
export const inOrder = (written: readonly string[], main: string): string[] => [
  main,
  ...written.filter((l) => l !== main).sort((a, b) => place(a) - place(b)),
];

/**
 * The languages a text for guests is written in: one is open, others can be started. Guests read
 * their own when it is here, else English, else the main one (`pickLanguage` in core).
 */
export function LanguageTabs({
  written,
  main,
  open,
  onOpen,
  onAdd,
  wrong,
}: {
  written: readonly string[];
  main: string;
  open: string;
  onOpen: (language: string) => void;
  /** Left out where nobody may write. */
  onAdd?: ((language: string) => void) | undefined;
  /** Something about this language still has to be put right. */
  wrong?: (language: string) => boolean;
}) {
  const t = useTranslations("perPlace.languages");
  const locale = useLocale();
  const name = (l: string): string => languageName(l, locale);
  const free = GUEST_LANGUAGES.filter((l) => l !== main && !written.includes(l));
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t("label")}>
        {inOrder(written, main).map((l) => (
          <button
            key={l}
            type="button"
            aria-pressed={l === open}
            onClick={() => onOpen(l)}
            data-testid={`language-${l}`}
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-sm font-semibold transition-colors pointer-coarse:min-h-11",
              l === open
                ? "bg-accent text-accent-foreground"
                : "bg-default text-muted hover:text-foreground",
            )}
          >
            {name(l)}
            {wrong?.(l) ? (
              <span className="size-2 rounded-full bg-danger" aria-hidden="true" />
            ) : null}
          </button>
        ))}
        {onAdd && free.length > 0 ? (
          <Select
            aria-label={t("add")}
            size="sm"
            value=""
            onChange={(l) => {
              if (l) onAdd(l);
            }}
            options={[
              { value: "", label: `+ ${t("add")}` },
              ...free.map((l) => ({ value: l, label: name(l) })),
            ]}
            className="w-44"
            testId="add-language"
          />
        ) : null}
      </div>
      <p className="text-xs text-muted">
        {written.length > 1
          ? t("reads", { fallback: name(written.includes("en") ? "en" : main) })
          : t("readsOne", { language: name(main) })}
      </p>
    </div>
  );
}
