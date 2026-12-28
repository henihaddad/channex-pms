"use client";

import { useState, useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { OpportunityActionRow } from "@pms/db";
import type { OpportunitiesView } from "@/server/opportunities";
import { announce, Button, Card, Chip } from "@/components/ui";
import { dayMonth, money } from "@/lib/format";
import { restoreOpportunityAction, undoOpportunityAction } from "./opportunities.actions";

const SHOWN = 6;

/** What was fixed and what it brought, and what was put aside and can come back. */
export function Fixed({
  done,
  aside,
  today,
  mayFix,
}: {
  done: OpportunityActionRow[];
  aside: OpportunitiesView["aside"];
  today: string;
  mayFix: boolean;
}) {
  const t = useTranslations("opportunities");
  const locale = useLocale();
  const [busy, start] = useTransition();
  const [all, setAll] = useState(false);
  const run = (step: () => Promise<{ ok: boolean }>, said: string) =>
    start(async () => {
      const r = await step().catch(() => ({ ok: false }));
      announce(r.ok ? said : t("note.failed"));
    });
  const sold = new Map<string, number>();
  for (const d of done)
    if (d.soldMinor > 0) sold.set(d.currency, (sold.get(d.currency) ?? 0) + d.soldMinor);
  const rows = all ? done : done.slice(0, SHOWN);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      {done.length > 0 ? (
        <Card title={t("done.title")} description={t("done.lead")} data-testid="opportunities-done">
          {sold.size > 0 ? (
            <p className="mb-3 rounded-control bg-success-soft px-4 py-3 text-sm font-semibold text-success-soft-foreground">
              {t("done.total", {
                amount: [...sold].map(([c, minor]) => money(minor, c, locale)).join(" + "),
              })}
            </p>
          ) : null}
          <ul className="divide-y divide-border">
            {rows.map((d) => (
              <li
                key={d.id}
                data-testid="fixed-row"
                className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 first:pt-0"
              >
                <div className="min-w-0 flex-1 basis-56 text-sm">
                  <p className="font-semibold">
                    <bdi>{d.listing}</bdi>{" "}
                    <span className="font-normal text-muted">
                      {t(`done.${d.kind}` as "done.blocked_nights", {
                        n: d.freed ?? 0,
                        off: Number(d.detail.off ?? 0),
                      })}
                    </span>
                  </p>
                  <p className="text-xs text-muted">
                    {t("done.by", {
                      name: d.actedByName ?? "API",
                      day: dayMonth(d.actedOn, locale),
                    })}
                    {" · "}
                    {d.state === "undone"
                      ? t("done.undone")
                      : d.freed === null
                        ? t("done.price")
                        : d.soldNights > 0
                          ? t("done.sold", {
                              n: d.soldNights,
                              amount: money(d.soldMinor, d.currency, locale),
                            })
                          : t("done.waiting")}
                  </p>
                </div>
                {mayFix && d.state === "applied" && d.operationId ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={busy}
                    onClick={() =>
                      run(
                        () =>
                          undoOpportunityAction({
                            propertyId: d.propertyId,
                            operationId: d.operationId!,
                          }),
                        t("note.undone"),
                      )
                    }
                  >
                    {t("undo")}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
          {done.length > SHOWN ? (
            <Button size="sm" variant="ghost" className="-ms-3" onClick={() => setAll(!all)}>
              {all ? t("fewerListings") : t("seeAll")}
            </Button>
          ) : null}
        </Card>
      ) : null}
      {aside.length > 0 ? (
        <Card title={t("aside.title")} data-testid="opportunities-aside">
          <ul className="divide-y divide-border">
            {aside.map((a) => (
              <li key={a.key} className="flex items-center gap-3 py-3 first:pt-0">
                <div className="min-w-0 flex-1 text-sm">
                  <p className="font-semibold">
                    <bdi>{a.listing}</bdi>
                  </p>
                  <p className="text-xs text-muted">{t(`names.${a.kind}`)}</p>
                </div>
                <Chip size="sm">
                  {a.until && a.until > today
                    ? t("aside.until", { day: dayMonth(a.until, locale) })
                    : t("aside.forGood")}
                </Chip>
                {mayFix ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={busy}
                    onClick={() =>
                      run(
                        () => restoreOpportunityAction({ propertyId: a.propertyId, keys: [a.key] }),
                        t("note.back"),
                      )
                    }
                  >
                    {t("aside.back")}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}
