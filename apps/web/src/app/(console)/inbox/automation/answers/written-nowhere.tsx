"use client";

import { useLocale, useTranslations } from "next-intl";
import type { Gap } from "@pms/core";
import type { AskedNowhere } from "@pms/jobs";
import Link from "@/components/link";
import { Card } from "@/components/ui";
import { gapHref, gapWords } from "@/lib/auto-answers";
import { useFirst } from "./use-first";

/** Places named in one line; the others are counted. */
const NAMED = 3;

/**
 * What guests asked last month and nobody has written down (ANS-11), the most frequent first: each
 * line leads to where it is written, once, for every guest after this one.
 */
export function WrittenNowhere({
  asked,
  talks,
  doors,
}: {
  asked: readonly AskedNowhere[];
  talks: number;
  doors: boolean;
}) {
  const t = useTranslations("answersPage.nowhere");
  const tr = useTranslations("replies");
  const locale = useLocale();
  const [first, more] = useFirst(asked, 6);
  if (talks === 0) return null;
  return (
    <Card
      title={t("title")}
      {...(asked.length > 0 ? { description: t("lead") } : {})}
      data-testid="written-nowhere"
    >
      {asked.length === 0 ? <p className="text-sm text-muted">{t("none")}</p> : null}
      <ul className="-my-3 divide-y divide-border">
        {first.map(({ gap, n, places, quote }) => (
          <li
            key={JSON.stringify(gap)}
            className="flex flex-col gap-1 py-3 text-sm"
            data-testid="nowhere-row"
          >
            <p className="flex flex-wrap items-baseline justify-between gap-x-4">
              <strong className="font-semibold first-letter:uppercase">
                {gapWords(tr, gap, locale)}
              </strong>
              <span className="text-xs text-muted">{t("times", { n })}</span>
            </p>
            {quote ? <p className="line-clamp-2 text-muted">{t("quote", { quote })}</p> : null}
            <WriteIt gap={gap} places={places} doors={doors} />
          </li>
        ))}
      </ul>
      {more}
    </Card>
  );
}

/** Where it is written down: at the place, or at each of them when several were asked. */
export function WriteIt({
  gap,
  places,
  doors,
}: {
  gap: Gap;
  places: ReadonlyArray<{ id: string; title: string }>;
  doors: boolean;
}) {
  const t = useTranslations("answersPage.nowhere");
  if (gap.at === "way_in" && !doors) return null;
  const say = t(gap.at === "house" ? "say" : "write");
  const others = places.length - NAMED;
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
      <span className="text-muted">{say}</span>
      {places.slice(0, NAMED).map((p) => {
        const href = gapHref(gap, p.id);
        // the settings on this page open by the browser's own jump to them
        const At = gap.at === "house" ? "a" : Link;
        return (
          <At
            key={p.id}
            href={href}
            className="inline-flex items-center font-semibold text-accent hover:underline pointer-coarse:min-h-11"
          >
            <bdi>{p.title}</bdi>
          </At>
        );
      })}
      {others > 0 ? <span className="text-muted">{t("more", { n: others })}</span> : null}
    </p>
  );
}
