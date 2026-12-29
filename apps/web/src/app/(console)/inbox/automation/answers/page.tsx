import { Suspense } from "react";
import { getTranslations } from "next-intl/server";
import { ClientMessages } from "@/components/client-messages";
import { guard } from "@/server/guard";
import { loadAnswers } from "./answers.actions";
import { AnswersView } from "./answers-view";
import { LastMonth, LastMonthLoading } from "./last-month";

export async function generateMetadata() {
  const t = await getTranslations("answersPage");
  return { title: t("title") };
}

/**
 * What places answer by themselves (spec 09 §9.2c): how they do it, what became of the last
 * questions, and what would become of last month's. Personas: the property manager, who decides it,
 * and guest relations, who write down what is missing.
 */
export default async function AutomaticAnswersPage() {
  const page = await guard(() => loadAnswers());
  return (
    <ClientMessages namespaces={["answersPage", "automatic.title", "replies", "perPlace"]}>
      <AnswersView page={page}>
        {page.may.read ? (
          <Suspense fallback={<LastMonthLoading />}>
            <LastMonth on={page.figures !== null} doors={page.may.doors} />
          </Suspense>
        ) : null}
      </AnswersView>
    </ClientMessages>
  );
}
