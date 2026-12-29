"use client";

import { useTranslations } from "next-intl";
import type { AnswerFigures } from "@pms/db";
import { Card, Facts, Stat } from "@/components/ui";
import { ReasonCounts } from "./reason-counts";

/** The last 30 days in numbers: what went out by itself, and what was left to people and why. */
export function AnswerFiguresCard({ figures: f }: { figures: AnswerFigures }) {
  const t = useTranslations("answersPage.month");
  if (f.waited === 0)
    return (
      <Card title={t("title")} data-testid="answer-figures">
        <p className="text-sm text-muted">{t("none")}</p>
      </Card>
    );
  const left = f.left.reduce((n, r) => n + r.n, 0);
  const beside = (["passed", "stopped", "wrong"] as const).filter((k) => f[k] > 0);
  return (
    <Card title={t("title")} className="flex flex-col gap-4" data-testid="answer-figures">
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label={t("waited")} value={f.waited} hint={t("waitedHint")} testId="figure-waited" />
        <Stat
          label={t("sent")}
          value={f.sent}
          hint={f.sent > 0 ? t("night", { n: f.atNight }) : undefined}
          testId="figure-sent"
        />
        <Stat label={t("left")} value={left} testId="figure-left" />
      </div>
      {left > 0 || beside.length > 0 ? (
        <div className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
          {left > 0 ? (
            <div>
              <h3 className="mb-1.5 font-sans text-xs font-semibold text-muted">{t("why")}</h3>
              <ReasonCounts why={f.left} />
            </div>
          ) : null}
          {beside.length > 0 ? <Facts items={beside.map((k) => [t(k), f[k]])} /> : null}
        </div>
      ) : null}
    </Card>
  );
}
