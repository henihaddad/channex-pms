import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { guard } from "@/server/guard";
import { opportunitiesView } from "@/server/opportunities";
import { withPermission } from "@/server/with-permission";
import { Fixed } from "./fixed";
import { OpportunityCards } from "./opportunity-cards";

const loadOpportunities = withPermission(
  "report:read",
  { scope: "organization", audit: false },
  (ctx) => opportunitiesView(ctx),
);

export async function generateMetadata() {
  const t = await getTranslations("opportunities");
  return { title: t("title") };
}

/** What is worth fixing today (spec 11 §11.8), what was fixed, and what that brought in. */
export default async function OpportunitiesPage() {
  const [view, t, locale, messages] = await Promise.all([
    guard(() => loadOpportunities()),
    getTranslations("opportunities"),
    getLocale(),
    getMessages(),
  ]);
  return (
    <div className="space-y-5" data-testid="opportunities">
      <PageHeader title={t("title")} description={t("lead")} />
      {/* the root layout sends only a few namespaces to the client; these cards need their own */}
      <NextIntlClientProvider locale={locale} messages={{ opportunities: messages.opportunities }}>
        <OpportunityCards cards={view.cards} today={view.today} />
        {view.cards.length === 0 ? (
          <Card>
            <EmptyState title={t("empty.title")} description={t("empty.body")} />
          </Card>
        ) : null}
        <Fixed done={view.done} aside={view.aside} today={view.today} />
      </NextIntlClientProvider>
    </div>
  );
}
