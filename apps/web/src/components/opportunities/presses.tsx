"use client";

import { useTranslations } from "next-intl";
import { Dotted } from "@/components/dotted";
import { Button, Card, Chip } from "@/components/ui";
import { elapsed } from "@/lib/format";
import { didWords, soldWords } from "@/lib/opportunity-words";
import type { OpportunityView, PressView } from "@/server/opportunities";
import { useDoing, useWords } from "./doing";

/** The last presses, with the nights that sold afterwards. */
export function Presses({
  done,
  now,
  can,
}: {
  done: readonly PressView[];
  now: string;
  can: OpportunityView["can"];
}) {
  const { t, say, locale } = useWords();
  const tp = useTranslations("perPlace");
  const { busy, takeBack } = useDoing();
  return (
    <Card title={t("done.title")} data-testid="done-opportunities">
      <ul className="divide-y divide-border/70">
        {done.map((p) => {
          const did = didWords(p, say, locale);
          return (
            <li
              key={p.id}
              className="flex items-center justify-between gap-4 py-3.5 text-sm first:pt-0 last:pb-0"
              data-testid="press"
            >
              <div className="min-w-0">
                <p className="font-semibold">{did}</p>
                <p className="mt-0.5 text-[13px] text-muted">
                  <Dotted
                    parts={[
                      t("done.ago", { ago: elapsed(p.at, new Date(now), locale) }),
                      soldWords(p, say, locale),
                    ]}
                  />
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {p.soldNights > 0 ? (
                  <Chip color="success" size="sm">
                    {t("nights", { n: p.soldNights })}
                  </Chip>
                ) : null}
                {(p.waiting ? can.write : p.canUndo && can.change) ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    onClick={() => takeBack(p)}
                    aria-label={t("done.undo", { what: did })}
                    data-testid="undo-press"
                  >
                    {tp("undo")}
                  </Button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
