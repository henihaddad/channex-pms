import { getTranslations } from "next-intl/server";
import type { LookBack } from "@pms/jobs";
import { Card } from "@/components/ui";
import { lastMonth } from "@/server/answers-page";
import { guard } from "@/server/guard";
import { withPermission } from "@/server/with-permission";
import { LookBackCard } from "./look-back";
import { WrittenNowhere } from "./written-nowhere";

const load = withPermission<[], LookBack>(
  "message:read",
  { scope: "organization", audit: false },
  (ctx) => lastMonth(ctx),
);

/**
 * Last month's conversations, read again: a second or so of work, so the page does not wait for it.
 * Whoever lets no place answer yet sees first what it would be like; the others, what is missing.
 */
export async function LastMonth({ on, doors }: { on: boolean; doors: boolean }) {
  const back = await guard(() => load());
  // where every place answers by itself, what became of its questions stands in the record
  const played =
    back.waited > 0 || back.talks === 0 ? <LookBackCard key="back" back={back} /> : null;
  const missing = (
    <WrittenNowhere key="missing" asked={back.nowhere} talks={back.talks} doors={doors} />
  );
  return <>{on ? [missing, played] : [played, missing]}</>;
}

export async function LastMonthLoading() {
  const t = await getTranslations("answersPage.back");
  return (
    <Card title={t("title")} aria-busy="true">
      <p className="text-sm text-muted">{t("loading")}</p>
      <div className="mt-4 flex flex-col gap-3" aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <span key={i} className="h-16 animate-pulse rounded-lg bg-default" />
        ))}
      </div>
    </Card>
  );
}
