"use client";

import { useLocale, useTranslations } from "next-intl";
import { Button, Dialog, LinkButton } from "@/components/ui";
import { fieldWords, whenWords } from "@/components/automatic/words";
import { toWords } from "@/lib/text-fields";
import type { OfferedMessage } from "@/server/automatic";
import { gist } from "./journey";

/** The ready-made messages that are not used yet, and an empty page (AUTO-12). */
export function AddDialog({
  offered,
  busy,
  onAdd,
  onClose,
}: {
  offered: readonly OfferedMessage[];
  busy: boolean;
  onAdd: (keys: string[]) => void;
  onClose: () => void;
}) {
  const t = useTranslations("automatic");
  const locale = useLocale();
  return (
    <Dialog
      open
      onClose={onClose}
      title={t("add")}
      description={t(offered.length > 0 ? "adding.lead" : "adding.all")}
      testId="add-message"
      className="w-[min(40rem,calc(100vw-2rem))]"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("adding.close")}
          </Button>
          <LinkButton href="/inbox/automation/new" variant="primary" data-testid="write-own">
            {t("adding.own")}
          </LinkButton>
        </>
      }
    >
      {offered.length > 0 ? (
        <ul className="-my-1 divide-y divide-border">
          {offered.map((o) => (
            <li
              key={o.key}
              className="flex items-start gap-4 py-3 text-sm"
              data-testid="ready-made"
              data-key={o.key}
            >
              <div className="min-w-0 flex-1">
                <p className="text-xs text-muted">{whenWords(t, o)}</p>
                <p className="font-semibold">{t(`ready.${o.key}`)}</p>
                <p className="line-clamp-2 text-muted" lang={locale}>
                  {toWords(gist(o.text), fieldWords(t))}
                </p>
              </div>
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => onAdd([o.key])}
                aria-label={t("list.addThis", { name: t(`ready.${o.key}`) })}
              >
                {t("adding.add")}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </Dialog>
  );
}
