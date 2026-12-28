"use client";

import { useState, useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import { AUTOPILOT_MODES, AUTOPILOT_TOPICS } from "@pms/core";
import { isOffered, languageName, listText } from "@/components/autopilot-text";
import { May } from "@/components/doors";
import Link from "@/components/link";
import { Alert, announce, Card, Chip, Select, cn } from "@/components/ui";
import type { AutopilotListing } from "@/server/autopilot";
import { setListingModeAction } from "./autopilot.actions";

/** Which listings go slower or faster, and which guides are too thin to answer from. */
export function Listings({
  listings,
  guideLocale,
}: {
  listings: AutopilotListing[];
  guideLocale: string;
}) {
  const t = useTranslations("autopilot");
  const locale = useLocale();
  const [failed, setFailed] = useState(false);
  const [busy, start] = useTransition();
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const choose = (propertyId: string, value: string) => {
    setChosen((c) => ({ ...c, [propertyId]: value }));
    start(async () => {
      const own = AUTOPILOT_MODES.find((m) => m === value) ?? null;
      const r = await setListingModeAction({ propertyId, mode: own }).catch(() => null);
      setFailed(!r?.ok);
      if (!r?.ok)
        setChosen((c) => Object.fromEntries(Object.entries(c).filter(([id]) => id !== propertyId)));
      announce(r?.ok ? t("saved") : t("failed"));
    });
  };
  return (
    <Card title={t("listings.title")} description={t("listings.sub")}>
      {failed ? <Alert className="mb-3">{t("failed")}</Alert> : null}
      <ul className="divide-y divide-border" data-testid="autopilot-listings">
        {listings.map((l) => {
          const known = l.topics.length;
          // a host who sells no late check-out has nothing left to write about it
          const topics = AUTOPILOT_TOPICS.filter((x) => !isOffered(x) || l.topics.includes(x));
          const complete = known === topics.length;
          return (
            <li
              key={l.id}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0"
              data-testid="autopilot-listing"
            >
              <div className="min-w-0 flex-1 basis-56">
                <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                  <bdi>{l.title}</bdi>
                  {l.stopped ? (
                    <Chip color="danger" size="sm">
                      {t("listings.stopped")}
                    </Chip>
                  ) : null}
                </p>
                <p className="mt-0.5 text-xs text-muted">
                  {l.languages.length > 0
                    ? t("listings.written", {
                        languages: listText(
                          l.languages.map((x) => languageName(x, locale)),
                          locale,
                        ),
                      })
                    : t("listings.noGuide")}{" "}
                  ·{" "}
                  <span className={cn(!complete && "text-warning-soft-foreground")}>
                    {t("listings.knowsCount", { n: known, total: topics.length })}
                  </span>
                  {complete ? null : (
                    <May do="property:publish_content">
                      {" · "}
                      <Link
                        href={`/properties/${l.id}/guide?locale=${l.languages[0] ?? guideLocale}`}
                        className="font-semibold whitespace-nowrap text-accent hover:underline"
                      >
                        {t("listings.complete")}
                      </Link>
                    </May>
                  )}
                </p>
              </div>
              <May
                do="automation:manage"
                otherwise={
                  <span className="text-sm text-muted">
                    {t(l.own ? `ladder.${l.own}.name` : "listings.follow")}
                  </span>
                }
              >
                <Select
                  aria-label={`${t("listings.step")}: ${l.title}`}
                  size="sm"
                  value={chosen[l.id] ?? l.own ?? ""}
                  onChange={(v) => choose(l.id, v)}
                  disabled={busy}
                  className="w-48 max-w-full"
                  testId="listing-step"
                >
                  <option value="">{t("listings.follow")}</option>
                  {AUTOPILOT_MODES.map((m) => (
                    <option key={m} value={m}>
                      {t(`ladder.${m}.name`)}
                    </option>
                  ))}
                </Select>
              </May>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
