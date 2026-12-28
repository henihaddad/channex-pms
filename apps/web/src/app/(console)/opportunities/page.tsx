import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { guard } from "@/server/guard";
import { myRights } from "@/server/my-rights";
import { opportunitiesView } from "@/server/opportunities";
import { withPermission } from "@/server/with-permission";
import { Fixed } from "./fixed";
import { OpportunityCards } from "./opportunity-cards";

const loadOpportunities = withPermission(
  "report:read",
  // they are about nights and prices, so they are for whoever may see those
  { scope: "organization", also: () => "ari:read", audit: false },
  (ctx) => opportunitiesView(ctx),
);

export async function generateMetadata() {
  const t = await getTranslations("opportunities");
  return { title: t("title") };
}

/** What is worth fixing today (spec 11 §11.8), what was fixed, and what that brought in. */
export default async function OpportunitiesPage() {
  const [view, rights, t, locale, messages] = await Promise.all([
    guard(() => loadOpportunities()),
    myRights(),
    getTranslations("opportunities"),
    getLocale(),
    getMessages(),
  ]);
  const mayFix = rights.may("ari:bulk_execute");
  return (
    <div className="space-y-5" data-testid="opportunities">
      <PageHeader title={t("title")} description={t("lead")} />
      {/* the root layout sends only a few namespaces to the client; these cards need their own */}
      <NextIntlClientProvider locale={locale} messages={{ opportunities: messages.opportunities }}>
        <OpportunityCards cards={view.cards} today={view.today} mayFix={mayFix} />
        {view.cards.length === 0 ? (
          <Card>
            <EmptyState title={t("empty.title")} description={t("empty.body")} />
          </Card>
        ) : null}
        <Fixed done={view.done} aside={view.aside} today={view.today} mayFix={mayFix} />
      </NextIntlClientProvider>
    </div>
  );
}
