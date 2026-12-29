"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { PageHeader } from "@/components/ui";
import { useChange } from "@/components/use-change";
import type { AnswersPage } from "@/server/answers-page";
import { AnswerFiguresCard } from "./answer-figures";
import { AnswerSettings } from "./answer-settings";
import { QuestionLog } from "./question-log";
import { TryQuestion } from "./try-question";

/** What is set on one side, what came of it on the other; `children` is last month, played again. */
export function AnswersView({ page, children }: { page: AnswersPage; children: ReactNode }) {
  const t = useTranslations("answersPage");
  const ta = useTranslations("automatic");
  const { toast, busy, change } = useChange();
  const { places, figures, log, may } = page;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        crumb={[{ href: "/inbox/automation", label: ta("title") }, { label: t("title") }]}
        title={t("title")}
        description={t("lead")}
      />
      {figures ? <AnswerFiguresCard figures={figures} /> : null}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:items-start">
        <div className="flex min-w-0 flex-col gap-5">
          <AnswerSettings properties={places} may={may.manage} busy={busy} change={change} />
          {places.length > 0 ? <TryQuestion places={places} doors={may.doors} /> : null}
        </div>
        <div className="flex min-w-0 flex-col gap-5">
          {children}
          {may.read && (figures || log.length > 0) ? <QuestionLog log={log} /> : null}
        </div>
      </div>
      {toast}
    </div>
  );
}
